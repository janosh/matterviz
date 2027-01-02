// @vitest-environment happy-dom
import { resolve } from 'node:path'
import { is_plain_object } from 'svelte-widgets/utils'
import { host } from '#lib/host.ts'
import { DEFAULTS } from '../../src/lib/settings.ts'
import { DATA_PROPS } from '../../extensions/anywidget/reactive.svelte.ts'
import { type Component, flushSync } from 'svelte'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vite-plus/test'
import {
  inline_workers,
  register_css,
  widget_scope,
} from '../../extensions/anywidget/vite.config.ts'
import { widget_css } from '../../extensions/anywidget/widget-css.ts'
import { widget_components } from '../../src/vite-plugins.ts'
import { COMPONENTS } from '../../src/elements/components.ts'
import { scoped_app_css } from '../../src/elements/scoped-css.ts'
import { MockModel } from './anywidget-mock-model.ts'
import { doc_query, library_prop_docs, PROP_DOCS_TIMEOUT } from './setup.ts'

const component_name = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1)
const { check_blob_workers, spectral_doc } = vi.hoisted(() => ({
  check_blob_workers: vi.fn(),
  // the generic wiring test's string seeds count as documents
  spectral_doc: (doc: unknown) =>
    typeof doc === `string` || (doc as { kind?: string } | null)?.kind === `doc`
      ? { normalized: doc }
      : null,
}))
// the real importer is covered in the pourbaix tests
const import_pymatgen_pourbaix = vi.hoisted(() =>
  vi.fn((json: unknown) => ({
    entries: [{ formula: `Zn`, energy: 0, of: json }],
    water_energy: -2.4583,
    log_conc: -5,
  })),
)
// Stub the data converters without pulling in the built dist bundle.
vi.mock(`matterviz`, async () => ({
  create_snapshot_provider: ({ slices }: { slices: { data: Float32Array }[] }) => ({
    slice: async () => slices[0].data,
  }),
  volume_from_json: (raw: unknown) => raw,
  // binary envelopes dispatch to their own decoders (real ones: anywidget-binary.test.ts)
  volume_from_binary: (raw: unknown) => ({ binary_volume: raw }),
  trajectory_from_binary: (value: unknown) => ({ binary_run_of: value }),
  structures_from_binary: (value: unknown) => [{ binary_structures: value }],
  structure_from_json: (await import(`../../src/lib/structure/parsers/json.ts`))
    .structure_from_json,
  is_plain_object,
  // the real one builds a run and throws on malformed payloads (covered in open.test.ts)
  trajectory_from_json: (value: unknown) => {
    if (value === `malformed`) throw new Error(`malformed trajectory`)
    return { run_of: value }
  },
  // like the real ones: a lone document normalizes, a {label: document} map returns null
  normalize_band_structure: spectral_doc,
  normalize_dos: spectral_doc,
  // one curve per `pdos` entry, null for a document without projections
  extract_phonon_pdos: (doc: { pdos?: string[] }, project: string) =>
    doc.pdos ? Object.fromEntries(doc.pdos.map((key) => [key, { project }])) : null,
  // foreign documents: the real importers are covered in the pourbaix, wulff and lobster tests
  import_pymatgen_pourbaix,
  chem_sys_sunburst_data: (await import(`../../src/lib/composition/chem-sys.ts`))
    .chem_sys_sunburst_data,
  // the real component defaults the writeback fallbacks come from
  ...(await import(`../../src/lib/rdf/compute-pdf.ts`)),
  POURBAIX_DEFAULTS: (await import(`../../src/lib/pourbaix/compute.ts`)).POURBAIX_DEFAULTS,
  WULFF_DEFAULTS: (await import(`../../src/lib/wulff/types.ts`)).WULFF_DEFAULTS,
  read_pseudopotentials: (files: unknown) => [{ label: `Fe`, data: files }],
  parse_surface_energies: (json: unknown) => ({ facets: [{ of: json }], lattice: `cubic` }),
  // every kind but COBI present, so the wiring test's seeded kind finds curves
  parse_lobster_files: (files: unknown) => ({
    by_kind: {
      get: (kind: string) => (kind === `COBI` ? undefined : { cohp: { files, kind } }),
      values: () => [{ cohp: { files } }].values(),
    },
    dos: { total: { dos_of: files } },
  }),
}))
// Track which component actually mounted, including when renders race.
const mounted = vi.hoisted(() => vi.fn())
const load_component = vi.hoisted(
  (): Record<string, () => Promise<{ default: unknown }>> => ({}),
)
vi.mock(`virtual:matterviz-widget-components`, () => {
  for (const widget_type of Object.keys(COMPONENTS))
    load_component[widget_type] = async () => ({ default: () => mounted(widget_type) })
  return { default: load_component }
})
vi.mock(`svelte-widgets/worker-client`, () => ({ check_blob_workers }))
// vite.config.ts defines it as the scoped app.css
vi.stubGlobal(`SCOPED_APP_CSS`, `.probe { color: red; }`)
// Each preprocessor module's functions record its name when called, so run_widget can check a
// widget reads only those its props load (DrivenProp.load), whichever widget loaded them first
const { preprocessor_reads, track_reads } = vi.hoisted(() => {
  const reads = new Set<string>()
  const track = (name: string) => async (import_original: () => Promise<object>) => ({
    preprocessor_name: name,
    ...Object.fromEntries(
      Object.entries(await import_original()).map(([key, value]) => [
        key,
        (...args: unknown[]) => {
          reads.add(name)
          return value(...args)
        },
      ]),
    ),
  })
  return { preprocessor_reads: reads, track_reads: track }
})
vi.mock(`../../extensions/anywidget/preprocessors/lobster.ts`, track_reads(`lobster`))
vi.mock(`../../extensions/anywidget/preprocessors/pourbaix.ts`, track_reads(`pourbaix`))
vi.mock(
  `../../extensions/anywidget/preprocessors/pseudopotential.ts`,
  track_reads(`pseudopotential`),
)
vi.mock(`../../extensions/anywidget/preprocessors/spectral.ts`, track_reads(`spectral`))
vi.mock(`../../extensions/anywidget/preprocessors/structures.ts`, track_reads(`structures`))
vi.mock(`../../extensions/anywidget/preprocessors/trajectory.ts`, track_reads(`trajectory`))
vi.mock(`../../extensions/anywidget/preprocessors/volume.ts`, track_reads(`volume`))
vi.mock(`../../extensions/anywidget/preprocessors/wulff.ts`, track_reads(`wulff`))
vi.mock(`matterviz/theme`, () => ({ COLOR_THEMES: {} }))
const { stop_theme } = vi.hoisted(() => ({ stop_theme: vi.fn() }))
vi.mock(`matterviz/theme/embedded`, () => ({
  detect_parent_theme: () => `light`,
  watch_theme: () => stop_theme,
}))

const anywidget_module = await import(`../../extensions/anywidget/anywidget.ts`)
const { WIDGETS, WIDGET_MODEL_KEYS, WIDGET_MODEL_META, WIDGET_MODEL_TARGETS, mount_spec } =
  anywidget_module
const standalone = await import(`../../extensions/anywidget/standalone.ts`)
// read now: mock call records don't survive into the tests
const check_blob_workers_calls = [...check_blob_workers.mock.calls]
// the preprocessor each prop loads, by name (mount_spec reads them loaded, as render() leaves them)
const loaded_names = new Map<unknown, string>()
for (const { load } of Object.values(WIDGETS).flatMap(({ drive }) => drive)) {
  if (load)
    loaded_names.set(load, ((await load()) as { preprocessor_name: string }).preprocessor_name)
}

test(`importing the widget bundle probes blob: workers once and floats panes fixed`, () => {
  expect(check_blob_workers_calls).toStrictEqual([[`MatterViz`, `classic`]])
  // so a pane overflows its notebook cell instead of being cut off at the cell's bottom
  expect(host.pane_position).toBe(`fixed`)
})

// inline_workers' transform as Vite calls it (it reads nothing from the plugin context)
const transform_inline_workers = inline_workers.transform as (
  code: string,
  identifier: string,
) => { code: string } | null
test(`anywidget inline_workers rewrites new Worker(new URL(...), options) to an inline import`, () => {
  const code = `new Worker(\n  new URL('./b.js', import.meta.url),\n  opts,\n)`
  expect(transform_inline_workers(code, `/x.js`)?.code).toBe(
    `import __inline_worker_0 from "./b.js?worker&inline"\nnew __inline_worker_0(\n  opts,\n)`,
  )
  expect(() =>
    transform_inline_workers(`new Worker(new URL(\`./a.js\`, import.meta.url))`, `/x.js`),
  ).toThrow(/unmatched new Worker/)
})

// register_css' hooks as Vite calls them (they read nothing from the plugin context): a Svelte
// style import becomes a side-effect module registering that style's ?inline CSS
test(`register_css has each Svelte component's CSS register itself with widget-css.ts`, () => {
  const resolve_id = register_css.resolveId as (
    source: string,
  ) => { id: string; moduleSideEffects: boolean } | null
  const load = register_css.load as (id: string) => string | null
  const style_id = `/lib/Plot.svelte?svelte&type=style&lang.css`
  const resolved = resolve_id(style_id)
  // vite:css and vite-plugin-svelte claim ids containing either
  expect(resolved?.id).not.toMatch(/\.css|\.svelte/)
  expect(resolved?.moduleSideEffects).toBe(true)
  const registry = resolve(import.meta.dirname, `../../extensions/anywidget/widget-css.ts`)
  expect(load(resolved?.id ?? ``)).toBe(
    `import css from "/lib/Plot.svelte?inline&svelte&type=style&lang.css"
import { widget_css } from ${JSON.stringify(registry)}
widget_css.register(css)`,
  )
  // the ?inline import goes on to vite:css, other modules to their plugins
  for (const source of [style_id.replace(`?`, `?inline&`), `/lib/a.ts`])
    expect(resolve_id(source)).toBeNull()
  expect(load(`/lib/a.ts`)).toBeNull()
  // other CSS would be emitted as a stylesheet no host loads
  expect(() => resolve_id(`./theme.css`)).toThrow(/no Svelte component style/)
})

// each widget loads its own registry component (its own chunk in the split build)
test(`widget_components loads each widget_type's registry component from lib_dir`, () => {
  const load = widget_components(`/lib`).load as (id: string) => string | null
  expect(load(`virtual:matterviz-widget-components`)).toBeNull() // only the resolved \0 id
  const code = load(`\0virtual:matterviz-widget-components`)
  for (const [widget_type, path] of Object.entries(COMPONENTS))
    expect(code).toContain(`"${widget_type}": () => import("/lib/${path}.svelte")`)
})

const as_model = (mock: MockModel) => mock as unknown as Parameters<typeof mount_spec>[0]
const listener_count = (model: MockModel) =>
  Object.values(model.listeners).reduce((sum, set) => sum + set.size, 0)

// Observe the actual live props at Svelte's mount boundary. The schema check below verifies
// each real component's $bindables, and anywidget-reactive exercises compiled bindings.
const run_widget = (widget_type: string, traits: Record<string, unknown> = {}) => {
  const model = new MockModel({ widget_type, ...traits })
  const component = vi.fn<Component<Record<string, unknown>>>(() => ({}))
  const target = document.createElement(`div`)
  const spec = WIDGETS[widget_type]
  const loaded = new Set(spec.drive.map(({ load }) => loaded_names.get(load)))
  // fails a read of a preprocessor no prop of the widget loads
  const check_reads = () => {
    const unloaded = [...preprocessor_reads].filter((name) => !loaded.has(name))
    preprocessor_reads.clear()
    expect(unloaded, `${widget_type} reads preprocessors its props don't load`).toStrictEqual(
      [],
    )
  }
  preprocessor_reads.clear()
  onTestFinished(mount_spec(as_model(model), target, spec, component))
  flushSync()
  check_reads()
  const props = component.mock.calls[0][1]
  const push = (key: string, value: unknown) => {
    flushSync(() => model.push_from_python(key, value))
    check_reads()
  }
  const write = (key: string, value: unknown) => {
    expect(Object.getOwnPropertyDescriptor(props, key)?.set, key).toBeTypeOf(`function`)
    flushSync(() => {
      props[key] = value
    })
  }
  return { model, props, push, write }
}

// the Python package's PlotControlsTraits: every plot widget forwards these flat (never as `controls`)
const controls_traits = {
  show_controls: false,
  controls_open: true,
  controls_toggle_props: { title: `Plot options` },
  controls_pane_props: { style: `width: 20rem` },
}
// The props named in `expected`, for exact (not toMatchObject's partial, nested) comparison
const pick = (props: Record<string, unknown>, expected: object) =>
  Object.fromEntries(Object.keys(expected).map((key) => [key, props[key]]))

// reactive_widget keeps undefined DATA_PROPS keys, whose setter lets a component write data it
// loads back unproxied, but Svelte throws props_invalid_value for an undefined $bindable with a
// default: the widgets' real components must declare none
// the custom elements define an accessor per prop, which shadows an HTMLElement member of that name
test(
  `widget writebacks bind real props without defaulting data or shadowing the DOM`,
  { timeout: PROP_DOCS_TIMEOUT },
  async () => {
    const library_docs = await library_prop_docs()
    // the registry shared with the custom elements: src/lib paths by widget_type
    const docs = Object.entries(COMPONENTS).map(([widget_type, path]) => {
      const component = component_name(path)
      const doc = library_docs[component]
      if (!doc) throw new Error(`No prop docs for widget component src/lib/${path}.svelte`)
      const bindings = new Set(
        doc.props.filter((prop) => prop.bindable).map((prop) => prop.name),
      )
      for (const { prop, writeback } of WIDGETS[widget_type].drive)
        if (writeback) expect.soft(bindings, component).toContain(prop)
      return [component, doc] as const
    })
    const defaulted = docs.flatMap(([component, { props }]) =>
      props
        .filter(
          ({ name, bindable, default: init }) => bindable && DATA_PROPS.has(name) && init,
        )
        .map(({ name, default: init }) => `${component}.${name} = ${init}`),
    )
    expect(defaulted).toStrictEqual([])
    const names = docs.flatMap(([, { props }]) => props.map(({ name }) => name))
    expect(new Set(names.filter((name) => name in HTMLElement.prototype))).toStrictEqual(
      new Set([`children`, `normalize`, `onkeydown`, `style`, `title`]),
    )
  },
)

// allow_file_drop reaches only viewers that declare it; others would spread it onto a div
const drop_zones = `structure trajectory convex_hull fermi_surface brillouin_zone phase_diagram
  ternary_phase_diagram xrd rdf_plot coordination_bar_plot coordination_cutoff_plot
  bond_angle_plot topology_plot pseudopotentials`
const drop_zone_widgets = new Set(drop_zones.split(/\s+/))

// The stylesheet the bundle injects into the notebook page
test(`scoped_app_css leaves only zero-specificity theme tokens outside the widget scope`, () => {
  const parts = scoped_app_css(widget_scope).split(`@scope (${widget_scope}) {`)
  expect(parts).toHaveLength(2)
  const [tokens, scoped] = parts
  const selectors = [...tokens.matchAll(/^[^{}\n][^{}]*(?=\{)/gm)].map(([selector]) =>
    selector.trim().replaceAll(/\s+/g, ` `),
  )
  expect(selectors).toStrictEqual([
    `:where(:root), :host`,
    `:where(:root[data-theme='white']), :host([data-theme='white'])`,
    `:where(:root[data-theme='black']), :host([data-theme='black'])`,
    `:where(:root), :host`,
  ])
  // a shadow root has no :root: a :root-only block left notebook buttons without --border-radius
  for (const selector of selectors) expect(selector).toContain(`:host`)
  // the host page keeps its own color-scheme and body/link/heading styles
  expect(tokens).not.toContain(`color-scheme`)
  expect(scoped).not.toContain(`matterviz-shell`)
  // widget text follows the widget's own color-scheme, not the page's inherited color, and a
  // fullscreen viewer's text the scheme it takes from the page background it paints
  expect(scoped).toContain(`:where(:scope, :fullscreen) { color: var(--text-color); }`)
  // bare-element rules apply, but only inside a widget
  for (const rule of [`button {`, `input[type='range'] {`, `table {`]) {
    expect(tokens).not.toContain(rule)
    expect(scoped).toContain(rule)
  }
})

// Each spec's own compute is the oracle; writeback props are covered by the round-trip tests
test.each(Object.entries(WIDGETS))(
  `%s seeds, re-drives on every dep change and gets allow_file_drop iff it has a drop zone`,
  (widget_type, spec) => {
    const deps = spec.drive.flatMap((driver) => driver.deps)
    const seeds = Object.fromEntries(deps.map((dep) => [dep, `seed:${dep}`]))
    const { model, props, push } = run_widget(widget_type, seeds)
    expect(props.allow_file_drop).toBe(drop_zone_widgets.has(widget_type) ? false : undefined)
    const driven_props = spec.drive.filter((driven_prop) => !driven_prop.writeback)
    // callbacks are fresh closures per compute, so only their presence can match
    const comparable = (value: unknown) => (typeof value === `function` ? Function : value)
    const expect_driven = ({ prop, compute }: (typeof driven_props)[number]) => {
      const expected = comparable(compute(as_model(model)))
      expect(comparable(props[prop])).toStrictEqual(expected)
    }
    for (const driven_prop of driven_props) expect_driven(driven_prop)
    // bump every dep, so a missing listener on a multi-dep derived prop is caught
    for (const driven_prop of driven_props) {
      for (const dep of driven_prop.deps) {
        push(dep, `bumped:${dep}`)
        expect_driven(driven_prop)
      }
    }
  },
)

// unset, a click keeps pinning the tile (tooltip and inset plot): no on_activate reaches it
test(`periodic_table tile clicks toggle active_elements only once Python sets a list`, () => {
  const { props, model, push } = run_widget(`periodic_table`, { active_elements: null })
  expect(props.on_activate).toBeUndefined()
  push(`active_elements`, [`Fe`])
  const click = (symbol: string) => {
    ;(props.on_activate as (elem: { symbol: string }) => void)({ symbol })
    flushSync()
  }
  click(`O`)
  expect(model.state.active_elements).toStrictEqual([`Fe`, `O`])
  click(`Fe`)
  expect(model.state.active_elements).toStrictEqual([`O`])
  expect(props.active_elements).toStrictEqual([`O`])
})

test(`scatter_plot point callbacks write active_point (monotonic event_id) and hovered_point`, () => {
  const { model, props } = run_widget(`scatter_plot`, { series: [] })
  const { on_point_click, on_point_hover } = props as Record<string, (data: unknown) => void>
  const point = { series_idx: 0, point_idx: 2, x: 1.5, y: 3.5 }
  on_point_click({ point })
  expect(model.state.active_point).toStrictEqual({ ...point, event_id: 1 })
  // re-click the same point -> distinct trait value via incremented event_id
  on_point_click({ point })
  expect(model.state.active_point).toStrictEqual({ ...point, event_id: 2 })
  // hover is leading-edge with no event_id
  on_point_hover({ point: { series_idx: 1, point_idx: 4, x: 2, y: 6 } })
  expect(model.state.hovered_point).toStrictEqual({ series_idx: 1, point_idx: 4, x: 2, y: 6 })
})

describe(`structure wiring`, () => {
  test.each([
    [`single object`, `density`, [`density`]],
    [`array`, [`density`, `spin`], [`density`, `spin`]],
    [`unset`, null, undefined],
    [
      `binary envelope beside JSON`,
      [{ format: `matterviz-binary-v1`, kind: `volume` }, `density`],
      [{ binary_volume: { format: `matterviz-binary-v1`, kind: `volume` } }, `density`],
    ],
  ] as const)(`normalizes %s volumetric_data`, (_shape, raw, expected) => {
    expect(
      run_widget(`structure`, { volumetric_data: raw }).props.volumetric_data,
    ).toStrictEqual(expected)
  })

  test(`replacing a snapshot replaces its provider even when the fields stay the same`, () => {
    const snapshot = (value: number) => ({
      format: `matterviz-binary-v1`,
      kind: `volume-snapshot`,
      volumes: [{ id: `rho` }],
      slices: [{ data: `plane` }],
      arrays: { plane: { shape: [1], dtype: `float32`, data: new Float32Array([value]) } },
    })
    const { props, push } = run_widget(`structure`, { volumetric_data: snapshot(1) })
    const first = props.volume_provider
    expect(first).toBeDefined()
    expect(props.analyze_symmetry).toBe(false)
    push(`volumetric_data`, snapshot(2))
    expect(props.volume_provider).not.toBe(first)
    push(`volumetric_data`, [])
    expect(props.volume_provider).toBeUndefined()
    expect(props.analyze_symmetry).toBeUndefined()
  })

  // site labels ride in scene_props (Structure has no top-level prop) and unset
  // auto_rotate/gizmo use the settings defaults so a notebook doesn't spin unlike the page
  test(`scene_props carries defaults, site labels and clears subkeys reactively`, () => {
    const { props, push } = run_widget(`structure`, {
      atom_radius: 0.5,
      show_site_labels: true,
    })
    const { auto_rotate, gizmo } = DEFAULTS.structure
    const scene_props = { atom_radius: 0.5, show_site_labels: true, auto_rotate, gizmo }
    expect(props.scene_props).toMatchObject(scene_props)
    expect(`show_site_labels` in props).toBe(false)
    push(`atom_radius`, 1.2)
    expect(props.scene_props).toMatchObject({ atom_radius: 1.2 })
    // cleared -> undefined, re-defaulted downstream by the component
    push(`atom_radius`, null)
    expect((props.scene_props as { atom_radius?: number }).atom_radius).toBeUndefined()
  })

  // the camera is set from Python through the same scene props a page embed passes
  test.each([
    [`camera_position`, [3, 4, 12]],
    [`camera_target`, [1, 1, 1]],
    [`camera_direction`, [1, 1, 1]],
    [`camera_up`, [0, 0, 1]],
    [`camera_projection`, `perspective`],
    [`fov`, 35],
    [`initial_zoom`, 2.5],
    [`rotation`, [0, 0.5, 0]],
    [`show_polyhedra`, `never`],
    [`ambient_light`, 0.6],
    [`directional_light`, 2.8],
    [`depth_cue`, 0.35],
  ])(`%s reaches scene_props of structure and trajectory viewers`, (key, value) => {
    const structure = run_widget(`structure`, { [key]: value })
    expect(structure.props.scene_props).toMatchObject({ [key]: value })
    expect(key in structure.props).toBe(false)
    const trajectory = run_widget(`trajectory`, { [key]: value })
    expect(trajectory.props.structure_props).toMatchObject({ scene_props: { [key]: value } })
  })

  // the legend and the docked site table can be kept out of a headless export
  test.each([
    [`show_legend`, false],
    [`site_sidebar`, true],
    [`site_sidebar`, `auto`],
  ])(`%s=%s is a top-level structure prop`, (key, value) => {
    expect(run_widget(`structure`, { [key]: value }).props[key]).toBe(value)
  })
})

describe(`WIDGET_MODEL_KEYS contract`, () => {
  // build/widget-model-schema.json types each key through its targets: the build fails on a key
  // without one
  test(`every model key has a schema target`, () => {
    for (const [widget_type, keys] of Object.entries(WIDGET_MODEL_KEYS)) {
      const targets = WIDGET_MODEL_TARGETS[widget_type]
      for (const key of keys) expect(targets[key], `${widget_type}.${key}`).not.toHaveLength(0)
      expect(new Set(Object.keys(targets)), widget_type).toStrictEqual(new Set(keys))
    }
    for (const key of [`atom_radius`, `vector_scale_mode`])
      expect(WIDGET_MODEL_TARGETS.structure[key]).toStrictEqual([[`scene_props`, key]])
    expect(WIDGET_MODEL_TARGETS.trajectory.atom_radius).toStrictEqual([
      [`structure_props`, `scene_props`, `atom_radius`],
    ])
    expect(WIDGET_MODEL_TARGETS.scatter_plot.x_range).toStrictEqual([[`x_axis`, `range`]])
    expect(WIDGET_MODEL_TARGETS.bands_and_dos.show_legend).toStrictEqual([
      [`bands_props`, `show_legend`],
      [`dos_props`, `show_legend`],
    ])
    expect(WIDGET_MODEL_TARGETS.scatter_plot.active_point).toStrictEqual([
      { type: [`object`, `null`] },
    ])
    // SpacegroupBarPlot renders its BarPlot without controls
    expect(WIDGET_MODEL_KEYS.spacegroup_bar).not.toContain(`show_controls`)
    // space groups of structures are found in the browser
    for (const widget_type of [`spacegroup_bar`, `spacegroup_sunburst`])
      expect(WIDGET_MODEL_KEYS[widget_type]).toStrictEqual(
        expect.arrayContaining([`data`, `structures`]),
      )
  })

  // what a wrapper generator needs beyond the key types: positional data keys in order, the
  // docstring of a class it writes whole, defaults where null doesn't mean unset, and the
  // outputs it makes read-only
  test(`WIDGET_MODEL_META lists data keys, docs, defaults and outputs`, () => {
    expect(Object.keys(WIDGET_MODEL_META)).toStrictEqual(Object.keys(WIDGET_MODEL_KEYS))
    const outputs: Record<string, string[]> = {}
    for (const [widget_type, meta] of Object.entries(WIDGET_MODEL_META)) {
      const { data_keys, defaults, doc } = meta
      const keys = WIDGET_MODEL_KEYS[widget_type]
      expect(data_keys.length, widget_type).toBeGreaterThan(0)
      expect(
        [...data_keys, ...Object.keys(defaults), ...meta.outputs].filter(
          (key) => !keys.includes(key),
        ),
      ).toStrictEqual([])
      expect(doc ?? ``, widget_type).not.toMatch(/\s{2}|^\s|\s$/)
      if (meta.outputs.length > 0) outputs[widget_type] = meta.outputs
    }
    // what the component computes or the pointer is over. Not active_point (scripts set it to
    // drive link_selection) nor a selection or setting Python also sets
    expect(outputs).toStrictEqual({
      scatter_plot: [`hovered_point`],
      eos_plot: [`fits`],
      pourbaix_diagram: [`hover_info`],
      cohp: [`hovered_bond`],
      wulff_shape: [`wulff_data`],
    })
    expect(WIDGET_MODEL_META.bands_and_dos.data_keys).toStrictEqual([
      `band_structs`,
      `doses`,
      `structure`,
    ])
    expect(WIDGET_MODEL_META.heatmap_matrix).toStrictEqual({
      data_keys: [`x_items`, `y_items`, `values`],
      defaults: { color_bar: {} },
      outputs: [],
      preprocessors: [],
    })
    expect(WIDGET_MODEL_META.scatter_plot.defaults).toStrictEqual({
      color_bar: {},
      size_legend: {},
    })
    expect(WIDGET_MODEL_META.structure).toStrictEqual({
      data_keys: [`structure`],
      defaults: {},
      outputs: [],
      preprocessors: [`structures`, `volume`],
    })
    expect(WIDGET_MODEL_META.eos_plot.doc).toMatch(/^Fit and plot an equation of state/)
  })

  test(`includes drive deps and interaction keys`, () => {
    // one spec per component of the registry shared with the custom elements
    expect(new Set(Object.keys(WIDGET_MODEL_KEYS))).toStrictEqual(
      new Set(Object.keys(COMPONENTS)),
    )
    const includes = (widget: string, keys: string) =>
      expect(WIDGET_MODEL_KEYS[widget], widget).toStrictEqual(
        expect.arrayContaining(keys.split(/\s+/)),
      )
    includes(`structure`, `atom_radius selected_sites show_controls`)
    for (const widget of [
      `brillouin_zone`,
      `fermi_surface`,
      `wulff_shape`,
      `binned_scatter_plot`,
    ])
      includes(widget, `show_controls`)
    includes(
      `scatter_plot`,
      `active_point hovered_point selected_point highlighted_ids show_legend marker_renderer`,
    )
    includes(`scatter_plot_3d`, `show_legend`)
    includes(`binned_scatter_plot`, `series annotation render_mode color_bar x_range`)
    includes(
      `periodic_table`,
      `tile_plots tile_plot_config split_layout tile_props active_elements`,
    )
    includes(`coordination_bar_plot`, `structures split_mode mode`)
    expect(WIDGET_MODEL_KEYS.coordination_bar_plot).not.toContain(`series`)
    const plot_widgets = `scatter_plot scatter_plot_3d bar_plot histogram treemap band_structure
      dos rdf_plot xrd bands_and_dos sunburst spacegroup_sunburst sankey box_plot ternary_plot
      neb_plot eos_plot
      coordination_bar_plot pourbaix_diagram cohp pdf_plot bond_angle_plot topology_plot msd_plot`
    for (const widget_type of plot_widgets.split(/\s+/)) {
      expect(WIDGET_MODEL_KEYS[widget_type], widget_type).toStrictEqual(
        expect.arrayContaining(Object.keys(controls_traits)),
      )
      expect(WIDGET_MODEL_KEYS[widget_type]).not.toContain(`controls`)
    }
    includes(
      `treemap`,
      `label_fit label_max_font_size label_min_font_size parent_label_font_size zoom_root_id
      metric_labels value_labels value_unit`,
    )
    for (const kind of [`treemap`, `sunburst`])
      includes(kind, `color_values color_scale color_bar color_bar_side`)
    // every cartesian plot takes a title, and its display, legend and padding where the
    // component hands them to the plot it wraps
    const titled = `scatter_plot bar_plot histogram box_plot binned_scatter_plot band_structure
      dos xrd rdf_plot neb_plot eos_plot pourbaix_diagram coordination_bar_plot
      coordination_cutoff_plot spacegroup_bar pdf_plot bond_angle_plot topology_plot msd_plot`
    for (const widget_type of titled.split(/\s+/)) {
      expect(WIDGET_MODEL_KEYS[widget_type], widget_type).toContain(`title`)
      // once per widget: the shared helper's, not a second one of the widget's own
      const title_props = WIDGETS[widget_type].drive.filter(({ prop }) => prop === `title`)
      expect(title_props, widget_type).toHaveLength(1)
    }
    const presented = `band_structure dos xrd cohp rdf_plot neb_plot eos_plot
      coordination_bar_plot coordination_cutoff_plot pdf_plot bond_angle_plot topology_plot
      msd_plot`
    for (const widget_type of presented.split(/\s+/))
      includes(widget_type, `x_axis y_axis display legend padding`)
  })
})

describe(`widget config wiring`, () => {
  test(`structure takes precedence over structure_string and data_url as source`, () => {
    const structure = { sites: [] }
    const { props, push } = run_widget(`structure`, { structure_string: `POSCAR` })
    expect(props.source).toStrictEqual({ data: `POSCAR`, filename: `string` })
    push(`structure`, structure)
    expect(props.source).toBeUndefined()
    push(`structure`, null)
    push(`data_url`, `/a.cif`)
    expect(props.source).toBe(`/a.cif`)
  })

  // chem_sys_hierarchy sends counted systems: the bundle builds and names the tree
  test.each([`treemap`, `sunburst`])(
    `%s builds its nodes from chem_sys_counts`,
    (widget_type) => {
      const chem_sys_counts = [{ chem_sys: `Fe-O`, formula: `FeO`, count: 2 }]
      const { props, push } = run_widget(widget_type, { chem_sys_counts })
      const metadata = { chem_sys: `Fe-O`, arity: 2 }
      const formulas = [{ id: `binary/Fe-O/FeO`, label: `FeO`, value: 2 }]
      const systems = [{ id: `binary/Fe-O`, label: `Fe-O`, metadata, children: formulas }]
      expect(props.data).toStrictEqual([{ id: `binary`, label: `binary`, children: systems }])
      push(`chem_sys_counts`, [{ chem_sys: `Li`, count: 3 }])
      const lithium = {
        id: `unary/Li`,
        label: `Li`,
        metadata: { chem_sys: `Li`, arity: 1 },
        value: 3,
      }
      expect(props.data).toStrictEqual([{ id: `unary`, label: `unary`, children: [lithium] }])
      const nodes = [{ label: `leaf`, value: 1 }]
      push(`data`, nodes)
      push(`chem_sys_counts`, null)
      expect(props.data).toStrictEqual(nodes)
    },
  )

  // the component takes a Set of element symbols, JSON a list
  test(`structure hidden_elements reaches the component as a Set, unset when cleared`, () => {
    const { props, push } = run_widget(`structure`, { hidden_elements: [`Na`, `Cl`] })
    expect(props.hidden_elements).toStrictEqual(new Set([`Na`, `Cl`]))
    push(`hidden_elements`, [`O`])
    expect(props.hidden_elements).toStrictEqual(new Set([`O`]))
    push(`hidden_elements`, null)
    expect(`hidden_elements` in props).toBe(false)
    const unset = run_widget(`structure`).props
    expect(`hidden_elements` in unset).toBe(false)
  })

  describe(`structure dicts`, () => {
    const species = [{ element: `C`, occu: 1 }]
    // a sheet as written by hand: no pbc, a zero cell vector and one kind of coordinates per site
    const sheet = {
      lattice: {
        matrix: [
          [2, 0, 0],
          [0, 4, 0],
          [0, 0, 0],
        ],
      },
      sites: [
        { species, abc: [0.5, 0.5, 0] },
        { species, xyz: [3, 1, 2] },
      ],
    }
    const read = {
      lattice: { pbc: [true, true, true], volume: 8 },
      sites: [
        { abc: [0.5, 0.5, 0], xyz: [1, 2, 0] },
        { abc: [1.5, 0.25, 2], xyz: [3, 1, 2] }, // not wrapped into the cell
      ],
    }
    const props_taking_structures = Object.entries(WIDGETS).flatMap(([widget_type, spec]) =>
      spec.drive
        .filter(({ prop }) => /^(?:structures?|reference|target)$/.test(prop))
        .map(({ prop }) => [widget_type, prop]),
    )

    test.each(props_taking_structures)(`%s completes its %s`, (widget_type, key) => {
      expect(run_widget(widget_type, { [key]: sheet }).props[key]).toMatchObject(read)
    })

    test.each([
      [
        `coordination_bar_plot`,
        `structures`,
        { a: sheet, b: { structure: sheet, color: `red` } },
        { a: read, b: { structure: read, color: `red` } },
      ],
      [`structure_explorer`, `structures`, [sheet], [read]],
      [
        `neb_plot`,
        `paths`,
        { hop: { images: [{ energy: 1, structure: sheet }] } },
        { hop: { images: [{ energy: 1, structure: read }] } },
      ],
    ])(`%s completes the structures nested in its %s`, (widget_type, key, value, expected) => {
      expect(run_widget(widget_type, { [key]: value }).props[key]).toMatchObject(expected)
    })

    test.each([
      [{ xyz: [0, 0, 0] }, `JSON site 1 has no species`],
      [{ species }, `JSON site 1 has neither abc nor xyz coordinates`],
    ])(`site %j fails by name`, (site, message) => {
      const structure = { ...sheet, sites: [site] }
      expect(() => run_widget(`structure`, { structure })).toThrow(message)
    })
  })

  // a slider streaming structures keeps one camera and selection until the atoms change
  test(`structure updates with the same species in order share a series key`, () => {
    const site = (element: string, xyz: number[]) => ({
      species: [{ element, occu: 1 }],
      abc: xyz,
      xyz,
    })
    const { props, push } = run_widget(`structure`, {
      structure: { sites: [site(`Ga`, [0, 0, 0]), site(`As`, [1, 1, 1])] },
    })
    const key = props.structure_series_key
    expect(key).toStrictEqual(expect.any(String))
    push(`structure`, { sites: [site(`Ga`, [0, 0, 0.5]), site(`As`, [1, 1, 1.5])] })
    expect(props.structure_series_key).toBe(key)
    for (const sites of [
      [site(`As`, [0, 0, 0]), site(`Ga`, [1, 1, 1])],
      [site(`Ga`, [0, 0, 0]), site(`As`, [1, 1, 1]), site(`Si`, [2, 2, 2])],
    ]) {
      push(`structure`, { sites })
      expect(props.structure_series_key).not.toBe(key)
    }
  })

  // a new structure clears highlights it isn't sent with, and traitlets send no event for an
  // unchanged list, so each structure re-sends Python's highlights as a fresh array
  test(`each structure update re-sends the highlighted sites`, () => {
    const { props, push } = run_widget(`structure`, {
      structure: { sites: [] },
      highlighted_sites: [1],
    })
    const first = props.highlighted_sites
    expect(first).toStrictEqual([1])
    push(`structure`, { sites: [] })
    const second = props.highlighted_sites
    expect(second).toStrictEqual([1])
    expect(second).not.toBe(first)
  })

  test.each([`trajectory`, `msd_plot`, `vacf_plot`])(
    `%s builds a run from its trait`,
    (kind) => {
      const payload = { frames: [{ step: 0, structure: { sites: [] } }] }
      const { props, push } = run_widget(kind, { trajectory: payload })
      expect(props.trajectory).toStrictEqual({ run_of: payload })
      const envelope = { format: `matterviz-binary-v1`, kind: `trajectory`, arrays: {} }
      push(`trajectory`, envelope)
      expect(props.trajectory).toStrictEqual({ binary_run_of: envelope })
      push(`trajectory`, null)
      expect(props.trajectory).toBeUndefined()
      // a malformed trait fails the mount instead of rendering an empty viewer
      expect(() => run_widget(kind, { trajectory: `malformed` })).toThrow(
        `malformed trajectory`,
      )
    },
  )

  // LAMMPS atom-type names travel inside loading_options, never as a top-level prop
  test(`trajectory feeds data_url to the file viewer and atom_type_mapping to loading_options`, () => {
    const mapping = { 1: `Si`, 2: `O` }
    const { props, push } = run_widget(`trajectory`, { data_url: `/dump.lammpstrj` })
    expect(props.source).toBe(`/dump.lammpstrj`)
    expect(`data_url` in props).toBe(false)
    expect(`loading_options` in props).toBe(false)
    expect(`atom_type_mapping` in props).toBe(false)
    push(`atom_type_mapping`, mapping)
    expect(props.loading_options).toStrictEqual({ atom_type_mapping: mapping })
    expect(`atom_type_mapping` in props).toBe(false)
    // None or {} drops loading_options entirely, no `{ atom_type_mapping: null }` shell
    for (const cleared of [null, {}]) {
      push(`atom_type_mapping`, mapping)
      push(`atom_type_mapping`, cleared)
      expect(`loading_options` in props).toBe(false)
    }
    expect(WIDGET_MODEL_KEYS.trajectory).toContain(`atom_type_mapping`)
  })

  test.each([
    [`trajectory`, `property_labels`, { energy: `Energy (eV)` }],
    [`bands_and_dos`, `fermi_level`, 0],
    [`periodic_table`, `color_scale`, { type: `log`, value_range: [1, null] }],
    [`periodic_table`, `color_bar`, null],
    [`heatmap_matrix`, `color_bar`, { orientation: `vertical` }],
    [`fermi_surface`, `color_bar`, null],
    [`fermi_surface`, `color_bar`, { title: `Velocity` }],
    [`composition`, `patterns`, { Fe: `/`, O: { shape: `dots`, size: 6 } }],
    [`scatter_plot_3d`, `point_tween`, { duration: 300, delay: 50 }],
    [`structure`, `cutaway`, { mode: `slab`, axis: 2, position: 0.5, thickness: 0.2 }],
    [`structure`, `highlighted_sites`, [1, 4]],
    [`structure`, `cell_type`, `conventional`],
    [`brillouin_zone`, `default_k_path`, true],
    [
      `brillouin_zone`,
      `k_path`,
      {
        points: [
          [0, 0, 0],
          [0.5, 0, 0],
        ],
        labels: [`Γ`, `X`],
        branches: [[0, 1]],
      },
    ],
    [`scatter_plot`, `selected_point`, { series_idx: 0, point_idx: 3 }],
    // None must reach the component (hides it), not fall back to its default
    [`scatter_plot`, `color_bar`, null],
    [`scatter_plot`, `size_legend`, null],
    [`scatter_plot`, `density_contours`, { levels: 3, filled: true }],
    [`bands_and_dos`, `bz_props`, { show_ibz: true }],
  ] as const)(`%s forwards %s directly`, (widget_type, prop, value) => {
    const { props } = run_widget(widget_type, { [prop]: value })
    expect(props[prop]).toStrictEqual(value)
  })

  // ipywidgets takes a trait named style for a model, so ours has another name than the prop
  test(`css becomes the component's style, live`, () => {
    const { model, props } = run_widget(`chem_pot_diagram`, { css: `height: 360px` })
    expect(props.style).toBe(`height: 360px`)
    expect(`css` in props).toBe(false)
    model.set(`css`, `height: 99px`)
    flushSync()
    expect(props.style).toBe(`height: 99px`)
  })

  // Widgets that embed a Structure have no such top-level props: these traits reach the
  // viewer via structure_props
  test.each(
    [`trajectory`, `structure_explorer`].flatMap((widget_type) => [
      [widget_type, `cutaway`, { mode: `plane`, axis: 0, position: 0.3, thickness: 0.25 }],
      [widget_type, `atom_color_config`, { mode: `property`, property_key: `novelty` }],
      [widget_type, `show_legend`, false],
    ]),
  )(`%s forwards %s inside structure_props`, (widget_type, key, value) => {
    const { model, props } = run_widget(widget_type, { [key]: value })
    expect(props.structure_props).toMatchObject({ [key]: value })
    expect(key in props).toBe(false)
    model.set(key, null) // cleared from Python: the viewer falls back to its default
    flushSync()
    expect((props.structure_props as Record<string, unknown>)[key]).toBeUndefined()
  })

  // large series arrive as binary plot-series envelopes and reach the component as typed
  // arrays next to their JSON series and fields; plain JSON series pass through unchanged
  test.each([
    `scatter_plot`,
    `binned_scatter_plot`,
    `bar_plot`,
    `histogram`,
    `box_plot`,
    `scatter_plot_3d`,
    `ternary_plot`,
  ] as const)(`%s decodes binary series`, (widget_type) => {
    const x = Float64Array.of(1, 2, 3)
    const binary = {
      format: `matterviz-binary-v1`,
      kind: `plot-series`,
      arrays: { x: { dtype: `float64`, shape: [3], data: new DataView(x.buffer) } },
      label: `big`,
    }
    const json = { x: [0], y: [1], label: `small` }
    const props = run_widget(widget_type, { series: [binary, json] }).props
    expect(props.series).toStrictEqual([{ label: `big`, x }, json])
  })

  // binned_scatter_plot has no settings pane, so no controls traits
  test.each([
    [
      `scatter_plot`,
      `x`,
      { show_legend: false, marker_renderer: `canvas`, ...controls_traits },
    ],
    [`bar_plot`, `y`, controls_traits],
    [`histogram`, `y`, controls_traits],
    [`binned_scatter_plot`, `x`, { annotation: `MAE = 0.1` }],
  ] as const)(`%s maps the %s range trait into axis config`, (widget_type, axis, extra) => {
    const { props } = run_widget(widget_type, {
      series: [],
      [`${axis}_axis`]: { label: `Count` },
      [`${axis}_range`]: [1, 5],
      ...extra,
    })
    expect(props[`${axis}_axis`]).toStrictEqual({ label: `Count`, range: [1, 5] })
    expect(pick(props, extra)).toStrictEqual(extra)
    expect(`${axis}_range` in props).toBe(false)
    expect(`controls` in props).toBe(false)
  })

  // the Bands/Dos/RdfPlot/XrdPlot wrappers hand the pane attribute props to PlotControls
  test.each([`scatter_plot_3d`, `band_structure`, `dos`, `rdf_plot`, `xrd`] as const)(
    `%s forwards flat controls including the pane attribute props`,
    (widget_type) => {
      const props = run_widget(widget_type, controls_traits).props
      expect(pick(props, controls_traits)).toStrictEqual(controls_traits)
      expect(`controls` in props).toBe(false)
    },
  )

  // pymatgen as_dict() documents reach Bands/Dos normalized, as {label: document} records
  test.each([
    [`band_structure`, [`band_structs`]],
    [`dos`, [`doses`]],
    [`bands_and_dos`, [`band_structs`, `doses`]],
  ] as const)(`%s normalizes lone and labeled spectral documents`, (widget_type, keys) => {
    const doc = { kind: `doc` }
    // mount with every spectral trait of the widget set to value
    const read_with = (value: unknown) => {
      const traits = Object.fromEntries(keys.map((key) => [key, value]))
      return run_widget(widget_type, traits).props
    }
    const lone = read_with(doc)
    for (const key of keys) expect(lone[key]).toStrictEqual({ '': { normalized: doc } })
    const labeled = read_with({ DFT: doc, MACE: doc })
    for (const key of keys)
      expect(labeled[key]).toStrictEqual({
        DFT: { normalized: doc },
        MACE: { normalized: doc },
      })
    expect(() => read_with({ DFT: 1 })).toThrow(`"DFT"`)
  })

  // `project` splits each DOS into its projected curves beside the Total, left out when stacked
  test.each([`dos`, `bands_and_dos`] as const)(`%s projects phonon DOS`, (widget_type) => {
    const doc = { kind: `doc`, pdos: [`Na`, `Cl`] }
    const read_doses = (traits: Record<string, unknown>) =>
      run_widget(widget_type, { project: `site`, ...traits }).props.doses
    const [curve, total] = [{ project: `site` }, { normalized: doc }]
    expect(read_doses({ doses: doc })).toStrictEqual({ Na: curve, Cl: curve, Total: total })
    expect(read_doses({ doses: doc, stack: true })).toStrictEqual({ Na: curve, Cl: curve })
    expect(read_doses({ doses: doc, project: null })).toStrictEqual({ '': total })
    const labeled = read_doses({ doses: { DFT: doc, ML: doc } }) as Record<string, unknown>
    expect(Object.keys(labeled)).toStrictEqual(
      [`DFT`, `ML`].flatMap((label) =>
        [`Na`, `Cl`, `Total`].map((key) => `${label} - ${key}`),
      ),
    )
    expect(labeled[`ML - Total`]).toStrictEqual(total)
    expect(() => read_doses({ doses: { DFT: { kind: `doc` } } })).toThrow(
      `DOS "DFT" has no site projections to project`,
    )
  })

  // matterviz-shaped data passes through, foreign documents are imported with the traits they
  // carry (pymatgen's water energy, a WulffShape lattice), which traits set explicitly override
  test.each([
    [
      `pourbaix_diagram`,
      `entries`,
      [{ formula: `Zn^2+`, energy: -1.5 }],
      `water_energy`,
      -2.4583,
    ],
    [`wulff_shape`, `facets`, [{ miller: [1, 0, 0], energy: 1 }], `lattice`, `cubic`],
  ] as const)(
    `%s takes native or imported %s`,
    (widget_type, key, native, extra, imported) => {
      const read_with = (traits: Record<string, unknown>) =>
        run_widget(widget_type, traits).props
      const native_props = read_with({ [key]: native })
      expect(native_props[key]).toStrictEqual(native)
      expect(extra in native_props).toBe(false)
      const doc = { foreign: true }
      const imported_props = read_with({ [key]: doc })
      expect(imported_props[key]).toStrictEqual([expect.objectContaining({ of: doc })])
      expect(imported_props[extra]).toBe(imported)
      expect(read_with({ [key]: doc, [extra]: 7 })[extra]).toBe(7)
    },
  )

  test(`cohp parses lobster_files, picks kind and shows DOSCAR's total DOS`, () => {
    const files = { 'COHPCAR.lobster': `...`, 'DOSCAR.lobster': `...` }
    const { props, push } = run_widget(`cohp`, { lobster_files: files })
    expect(props.cohp).toStrictEqual({ files })
    expect(props.doses).toStrictEqual({ Total: { dos_of: files } })
    push(`kind`, `COOP`)
    expect(props.cohp).toStrictEqual({ files, kind: `COOP` })
    expect(() => push(`kind`, `COBI`)).toThrow(`hold no COBICAR.lobster`)
  })

  test(`structure_diff turns the inner viewer's file drops off`, () => {
    const { props } = run_widget(`structure_diff`, {
      structure_props: { style: `height: 300px` },
    })
    expect(props.structure_props).toStrictEqual({
      allow_file_drop: false,
      style: `height: 300px`,
    })
  })

  test(`bands_and_dos forwards controls into both child prop bags`, () => {
    const { props } = run_widget(`bands_and_dos`, {
      show_legend: false,
      show_raw: true,
      ...controls_traits,
    })
    expect(props.bands_props).toStrictEqual({ show_legend: false, ...controls_traits })
    expect(props.dos_props).toMatchObject({ show_raw: true, ...controls_traits })
    expect(`show_controls` in props).toBe(false)
  })
})

// A missing/None writeback trait seeds (and reverts to) the component fallback, never null.
// Each value differs from the one before it, so every step can fail.
describe(`writeback wiring`, () => {
  test.each([
    [`structure`, `selected_sites`, [], [3], [5, 6]],
    [`structure`, `hovered_site_idx`, null, 2, 9],
    [`structure`, `active_volume_id`, null, `potential`, `spin`],
    [`structure`, `display_mode`, `structure`, `slice`, `slice`],
    [`structure`, `slice_settings`, {}, { position: 0.25 }, { position: 0.75 }],
    [`structure`, `active_pane`, null, `flight`, `export`],
    [`structure`, `supercell_scaling`, `1x1x1`, `2x2x2`, `3x1x1`],
    [
      `structure`,
      `atom_color_config`,
      {
        mode: `element`,
        color_scale: DEFAULTS.structure.atom_color_scale,
        scale_type: DEFAULTS.structure.atom_color_scale_type,
      },
      { mode: `coordination` },
      { mode: `wyckoff` },
    ],
    [`trajectory`, `fps`, DEFAULTS.trajectory.fps, 30, 2.5],
    [`trajectory`, `current_step_idx`, 0, 7, 3],
    [`trajectory`, `display_mode`, `auto`, `plot`, `structure`],
    [`trajectory`, `plot_type`, `time-series`, `distribution`, `distribution`],
    [`trajectory`, `distribution_property`, null, `energy`, `force_max`],
    [`trajectory`, `active_pane`, null, `hotspots`, `flight`],
    [`trajectory`, `data_inspector_open`, false, true, true],
    [`scatter_plot`, `controls_open`, false, true, true],
    [`eos_plot`, `controls_open`, false, true, true],
    [`spacegroup_sunburst`, `controls_open`, false, true, true],
    [`spacegroup_sunburst`, `zoom_root_id`, null, `cubic`, `hexagonal`],
    [`histogram`, `selected_series_idx`, 0, 2, 1],
    [`histogram`, `bins`, null, 30, [0, 1, 3]],
    [`histogram`, `normalize`, DEFAULTS.histogram.normalize, `density`, `probability`],
    [`histogram`, `mode`, DEFAULTS.histogram.mode, `single`, `single`],
    [`bar_plot`, `orientation`, `vertical`, `horizontal`, `horizontal`],
    [`bar_plot`, `mode`, `overlay`, `stacked`, `grouped`],
    [`treemap`, `zoom_root_id`, null, `root/child-a`, `root/child-b`],
    [`sunburst`, `zoom_root_id`, null, `root/child-a`, `root/child-b`],
    [`ternary_phase_diagram`, `selected_phase`, null, 2, 0],
    [`ternary_phase_diagram`, `pinned_composition`, null, [0.2, 0.3], [0.5, 0.1]],
    [`neb_plot`, `active_path_key`, ``, `path_a`, `path_b`],
    [`neb_plot`, `active_image_idx`, 0, 3, 1],
    [`neb_plot`, `coord_mode`, `arc_length`, `image_index`, `image_index`],
    [`neb_plot`, `energy_reference`, `initial`, `absolute`, `absolute`],
    [`neb_plot`, `show_spline`, true, false, false],
    [`band_structure`, `units`, `THz`, `meV`, `cm^-1`],
    [`dos`, `sigma`, 0, 0.2, 0.5],
    [`dos`, `show_raw`, false, true, true],
    [`dos`, `spin_mode`, `mirror`, `overlay`, `up_only`],
    [`xrd`, `radiation`, `xray`, `neutron`, `electron`],
    [`pdf_plot`, `quantity`, `reduced_g_r`, `g_r`, `g_r`],
    [`pdf_plot`, `cutoff`, 30, 12, 20],
    [`pdf_plot`, `n_bins`, 1500, 200, 400],
    [`bond_angle_plot`, `mode`, `grouped`, `stacked`, `overlay`],
    [`topology_plot`, `mode`, `grouped`, `stacked`, `overlay`],
    [`saed_pattern`, `selected_spot`, null, { hkl: [1, 0, 0] }, { hkl: [0, 1, 0] }],
    [
      `heatmap_matrix`,
      `color_scale`,
      `interpolateViridis`,
      `interpolateCool`,
      `interpolateWarm`,
    ],
    [`heatmap_matrix`, `show_values`, false, true, `auto`],
    [`heatmap_matrix`, `symmetric`, false, `lower`, `upper`],
    [`heatmap_matrix`, `controls_open`, false, true, true],
    [`composition`, `mode`, `pie`, `bar`, `bubble`],
    [`composition`, `color_scheme`, `Vesta`, `Jmol`, `Alloy`],
    [`convex_hull`, `show_stable`, true, false, false],
    [`convex_hull`, `show_unstable`, true, false, false],
    [`convex_hull`, `show_hull_faces`, true, false, false],
    [`convex_hull`, `color_mode`, `energy`, `stability`, `stability`],
    [`convex_hull`, `color_scale`, `interpolateViridis`, `interpolateCool`, `interpolateWarm`],
    [`phonon_mode_explorer`, `selection`, null, { mode_idx: 2 }, { mode_idx: 5 }],
    [`structure_explorer`, `selected_idx`, 0, 3, 7],
    [`structure_explorer`, `active_elements`, [], [`Fe`], [`Fe`, `O`]],
    [`pourbaix_diagram`, `log_conc`, -6, -4, -2], // imported: trait, else pymatgen's, else default
  ] as const)(
    `%s %s round-trips and falls back when cleared`,
    (widget_type, key, default_value, local_value, python_value) => {
      const { props, model, push, write } = run_widget(widget_type)
      expect(props[key]).toStrictEqual(default_value)
      expect(model.save_count).toBe(0) // initial writeback effects are no-ops
      expect([local_value, python_value]).not.toContainEqual(default_value)
      write(key, local_value)
      expect(model.state[key]).toStrictEqual(local_value)
      expect(model.save_count).toBe(1)
      // cleared from Python -> revert to default, without a writeback echo
      push(key, null)
      expect(props[key]).toStrictEqual(default_value)
      push(key, python_value) // Python -> component, still no echo
      expect(props[key]).toStrictEqual(python_value)
      expect(model.save_count).toBe(1)
    },
  )
})

describe(`imported and output writebacks`, () => {
  // every setting a widget's controls change syncs back, seeded with the component's default
  test.each([
    [
      `structure_diff`,
      { matching: `auto`, remove_drift: true, show_ghost: true, show_arrows: true },
      { arrow_scale: 1, hovered_site_idx: null },
    ],
    [
      `pourbaix_diagram`,
      { log_conc: -6, composition: null, temperature: 298.15, controls_open: false },
      { show_water_lines: true, show_labels: true, heatmap_formula: null },
    ],
    [
      `cohp`,
      { spin_mode: `overlay`, show_integrated: false, shift_to_fermi: true },
      { show_average: false, controls_open: false },
    ],
    [
      `wulff_shape`,
      { surface_opacity: 1, edge_color: `#222222`, edge_width: 0.006, show_vectors: true },
      { show_legend: true, camera_projection: `perspective` },
    ],
  ] as const)(`%s seeds every synced setting with its default`, (widget_type, ...parts) => {
    const expected = Object.assign({}, ...parts)
    const synced = WIDGETS[widget_type].drive.filter(
      (spec) => spec.writeback && !spec.to_model,
    )
    expect(new Set(synced.map(({ prop }) => prop))).toStrictEqual(
      new Set(Object.keys(expected)),
    )
    const props = run_widget(widget_type).props
    expect(pick(props, expected)).toStrictEqual(expected)
  })

  test(`pourbaix_diagram imports entries once and writes a moved log_conc over the imported`, () => {
    const { model, props, write } = run_widget(`pourbaix_diagram`, {
      entries: { foreign: true },
    })
    expect(import_pymatgen_pourbaix).toHaveBeenCalledOnce() // for all 5 props reading it
    expect(props.log_conc).toBe(-5)
    expect(model.save_count).toBe(0)
    write(`log_conc`, -2)
    expect(model.state.log_conc).toBe(-2)
  })

  // outputs reach Python as summaries, sent again only when the summary changes, null once gone
  const plane = {
    label: `Zn^2+`,
    species: [{ entry: { formula: `Zn^2+`, energy: -1.524 }, aqueous: true, weight: 1 }],
    metal_fractions: { Zn: 1 },
    offset: 1,
    ph_coeff: 0,
    potential_coeff: -2,
  }
  const families = [
    { miller: [1, 1, 1], n_facets: 8, area_fraction: 0.9 },
    { miller: [1, 0, 0], n_facets: 0, area_fraction: 0 },
  ]
  const numbers = { surface_area: 5.1, weighted_surface_energy: 1.9, shape_factor: 5.3 }
  const geometry = { facets: [{}], edges: [[0, 1]], point_group: [] }
  test.each([
    [
      `pourbaix_diagram`,
      `hover_info`,
      (ph: number) => ({ plane, ph, potential: 0.5, energy: -1 }), // pointer moves in a domain
      {
        label: `Zn^2+`,
        species: [{ formula: `Zn^2+`, aqueous: true, weight: 1 }],
        metal_fractions: { Zn: 1 },
      },
    ],
    [
      `wulff_shape`,
      `wulff_data`,
      // only the geometry changes
      (z: number) => ({ ...geometry, vertices: [[0, 0, z]], families, ...numbers }),
      { families, absent_families: [[1, 0, 0]], ...numbers },
    ],
    // sent as they are
    [
      `eos_plot`,
      `fits`,
      () => [{ kind: `vinet`, rmse: 0.01 }],
      [{ kind: `vinet`, rmse: 0.01 }],
    ],
    [`cohp`, `hovered_bond`, () => `Fe1-O2`, `Fe1-O2`],
  ] as const)(`%s sends %s to Python as a summary`, (widget_type, key, value_at, summary) => {
    const { props, model, push, write } = run_widget(widget_type)
    expect(props[key]).toBeNull()
    expect(model.save_count).toBe(0)
    write(key, value_at(1))
    expect(model.state[key]).toStrictEqual(summary)
    expect(model.save_count).toBe(1)
    write(key, value_at(2))
    expect(model.save_count).toBe(1)
    write(key, null)
    expect(model.state[key]).toBeNull()
    expect(model.save_count).toBe(2)
    // an output is never driven: a value Python holds doesn't reach the component
    push(key, summary)
    expect(props[key]).toBeNull()
  })
})

// render() as anywidget calls it (RenderProps also wants signal/host/experimental, unused here)
const render = async (model: MockModel, element = document.createElement(`div`)) =>
  (await anywidget_module.default.render({
    model: as_model(model),
    el: element,
  } as never)) as () => void

describe(`render() lifecycle`, () => {
  // via the real entry point, so cleanup_element + cleanups wiring is covered too
  test(`the render() disposer unregisters all model listeners`, async () => {
    const model = new MockModel({ widget_type: `structure` })
    const element = document.createElement(`div`)
    document.body.append(element)
    const dispose = await render(model, element)
    flushSync()
    expect(listener_count(model)).toBeGreaterThan(0)
    // the app styles reach only into elements of the scope class, which render() gives the widget
    expect(element.matches(widget_scope)).toBe(true)
    // fills its output cell: max-width caps overflow, no margin leaves a gap on one side
    expect(element.style.cssText).toBe(`box-sizing: border-box; max-width: 100%;`)
    dispose()
    expect(listener_count(model)).toBe(0)
  })

  // constructed sheets shared by every widget, never <style>/<link> or host-applied _css: each
  // root a widget renders in, the document (Jupyter) and each shadow root (marimo), adopts every
  // sheet the split build's chunks registered once, in registration order, the app sheet last
  test(`each root adopts every registered sheet once with the app sheet last`, async () => {
    const div = () => document.createElement(`div`)
    const [in_document, ...hosts] = [div(), div(), div()]
    document.body.append(in_document, ...hosts)
    const shadows = hosts.map((host_el) => host_el.attachShadow({ mode: `open` }))
    const elements = [div(), div(), div()]
    shadows[0].append(elements[0], elements[1])
    shadows[1].append(elements[2])
    // a sheet the page adopted itself stays ahead of the widget's
    const page_sheet = new CSSStyleSheet()
    document.adoptedStyleSheets = [page_sheet]
    // the component's chunk registers its CSS as it loads, between styling and mount
    const { structure } = load_component
    let chunk_loaded = false
    load_component.structure = async () => {
      if (!chunk_loaded) widget_css.register(`.structure-chunk { color: blue; }`)
      chunk_loaded = true
      return structure()
    }
    const disposers = await Promise.all(
      [...elements, in_document].map((element) =>
        render(new MockModel({ widget_type: `structure` }), element),
      ),
    ).finally(() => (load_component.structure = structure))
    const css_of = (sheet: CSSStyleSheet) =>
      [...sheet.cssRules].map((css_rule) => css_rule.cssText).join(`\n`)
    // the same sheet objects in every root, each holding its expected CSS
    const expect_sheets = (css: string[]) => {
      const ours = shadows[0].adoptedStyleSheets
      expect(ours.map((sheet, idx) => css_of(sheet).includes(css[idx]))).toStrictEqual(
        css.map(() => true),
      )
      for (const root of [...shadows, document]) {
        const expected = [...(root === document ? [page_sheet] : []), ...ours]
        expect(root.adoptedStyleSheets.map((sheet) => expected.indexOf(sheet))).toStrictEqual(
          expected.map((_sheet, idx) => idx),
        )
      }
    }
    const app_css = `.cell-output-ipywidget-background:has(${widget_scope})`
    expect_sheets([`.structure-chunk`, app_css])
    expect(css_of(shadows[0].adoptedStyleSheets[1])).toContain(`.probe`)
    // a chunk loaded after mount (a lazily imported pane) restyles every root, app sheet still last
    widget_css.register(`.later-chunk { color: green; }`)
    expect_sheets([`.structure-chunk`, `.later-chunk`, app_css])
    for (const root of [document, ...shadows])
      expect(root.querySelector(`link[rel=stylesheet], style`)).toBeNull()
    for (const dispose of disposers) dispose()
    for (const host_el of [...hosts, in_document]) host_el.remove()
    document.adoptedStyleSheets = []
  })

  // what its props read (a preprocessor, its own chunk in the split build), before they compute
  test(`render() loads each prop's preprocessor with the component, before mounting`, async () => {
    const events: string[] = []
    const { drive } = WIDGETS.histogram
    const loaded_prop = {
      prop: `preprocessed`,
      deps: [],
      compute: () => events.push(`computed`),
      load: async () => events.push(`loaded`),
    }
    WIDGETS.preprocessed = { ...WIDGETS.histogram, drive: [...drive, loaded_prop] }
    load_component.preprocessed = async () => ({
      default: () => {
        events.push(`mounted`)
        return {}
      },
    })
    const model = new MockModel({ widget_type: `preprocessed`, _synced_keys: [] })
    const dispose = await render(model).finally(() => {
      delete WIDGETS.preprocessed
      delete load_component.preprocessed
    })
    expect(events).toStrictEqual([`loaded`, `computed`, `mounted`])
    dispose()
  })

  // e.g. on a malformed trait. The theme watcher and partial DOM go too
  test(`a throwing mount unregisters the model listeners it added`, async () => {
    const model = new MockModel({ widget_type: `throwing`, series: [], _synced_keys: [] })
    const element = document.createElement(`div`)
    const component = () => {
      element.append(document.createElement(`span`))
      throw new Error(`bad trait`)
    }
    WIDGETS.throwing = WIDGETS.scatter_plot
    load_component.throwing = async () => ({ default: component })
    expect(() =>
      mount_spec(as_model(model), element, WIDGETS.throwing, component as never),
    ).toThrow(`bad trait`)
    expect(listener_count(model)).toBe(0)
    await expect(render(model, element)).rejects.toThrow(`bad trait`)
    delete WIDGETS.throwing
    delete load_component.throwing
    expect([listener_count(model), stop_theme.mock.calls.length]).toStrictEqual([0, 1])
    // the partial DOM gives way to the error: anywidget itself only logs it, leaving a blank cell
    expect(element.querySelector(`span`)).toBeNull()
    expect(element.textContent).toMatch(/^MatterViz throwing: bad trait/) // + Svelte's dev stack
    // and Python hears of it (widget.render_error), until a later render succeeds
    expect(model.get(`_render_error`)).toMatch(/^bad trait/)
    const fixed = { widget_type: `scatter_plot`, series: [], _synced_keys: [] }
    const rendered = new MockModel({ ...fixed, _render_error: `stale` })
    const dispose = await render(rendered, element)
    expect(rendered.get(`_render_error`)).toBeNull()
    dispose()
    await expect(render(new MockModel({ widget_type: `toString` }), element)).rejects.toThrow(
      `Unknown or missing`,
    )
    expect(element.textContent).toBe(
      `MatterViz toString: Unknown or missing widget_type: 'toString'`,
    )
  })

  // a wrapper/bundle version mismatch names the traits the bundle would silently drop and
  // both fixes, since either side can be the stale one
  test.each([
    [`scatter_plot`, [`series`, `widget_type`, `css`, `show_controls`, `x_axis`], null],
    [
      `scatter_plot`,
      [`series`, `ghost_trait`, `other_ghost`],
      `scatter_plot trait(s) ghost_trait, other_ghost.`,
    ],
    // show_controls is a key like any other: unread, it is named too
    [`chem_pot_diagram`, [`entries`, `css`], null],
    [`composition`, [`css`, `show_controls`], `composition trait(s) show_controls.`],
    [`scatter_plot`, `series`, `_synced_keys must be a list of trait names, got string.`],
    [`scatter_plot`, undefined, `_synced_keys must be a list of trait names, got undefined.`],
  ])(
    `render() checks %s _synced_keys %j against the spec`,
    async (widget_type, synced_keys, error) => {
      const model = new MockModel({ widget_type, _synced_keys: synced_keys })
      const element = document.createElement(`div`)
      if (error === null) {
        const unmount = await render(model, element)
        expect(element.textContent).not.toContain(`_synced_keys`)
        return unmount()
      }
      await expect(render(model, element)).rejects.toThrow(error)
      expect(element.textContent).toMatch(new RegExp(`^MatterViz ${widget_type}: `))
      expect(element.textContent).toContain(
        `${error} Python wrapper and bundle versions differ: `,
      )
      expect(element.textContent).toMatch(
        /or load the bundle version matching the Python package\.$/,
      )
      expect(listener_count(model)).toBe(0) // thrown before mount added any
    },
  )

  // the view can't show Python's state, so it gives way to the error
  test(`a malformed trait update tears the widget down and shows the error`, async () => {
    const console_error = vi.spyOn(console, `error`).mockImplementation(() => {})
    const model = new MockModel({ widget_type: `trajectory` })
    const element = document.createElement(`div`)
    await render(model, element)
    model.push_from_python(`trajectory`, `malformed`)
    expect(element.textContent).toBe(`MatterViz trajectory: malformed trajectory`)
    expect([listener_count(model), stop_theme.mock.calls.length]).toStrictEqual([0, 1])
    expect(console_error).toHaveBeenCalledOnce()
  })

  test.each([`pending`, `mounted`])(
    `replacing a %s widget makes its disposer inert`,
    async (state) => {
      const element = document.createElement(`div`)
      const first = new MockModel({ widget_type: `structure` })
      const second = new MockModel({ widget_type: `scatter_plot` })
      const initial = render(first, element)
      if (state === `mounted`) await initial
      const [dispose_first, dispose_second] = await Promise.all([
        initial,
        render(second, element),
      ])
      expect(mounted.mock.calls).toStrictEqual(
        state === `mounted` ? [[`structure`], [`scatter_plot`]] : [[`scatter_plot`]],
      )
      expect(listener_count(first)).toBe(0)
      expect(listener_count(second)).toBeGreaterThan(0)
      expect(stop_theme).toHaveBeenCalledOnce()
      dispose_first()
      expect(listener_count(second)).toBeGreaterThan(0)
      dispose_second()
      expect([listener_count(second), stop_theme.mock.calls.length]).toStrictEqual([0, 2])
    },
  )
})

describe(`export_svg`, () => {
  afterEach(() => {
    delete WIDGETS.export_probe
    delete load_component.export_probe
  })
  const html_ns = `http://www.w3.org/1999/xhtml`
  // happy-dom lays nothing out, so each node reports the given size
  const sized = (tag: string, [width, height]: [number, number], ...children: Element[]) => {
    const ns = [`div`, `canvas`].includes(tag) ? html_ns : `http://www.w3.org/2000/svg`
    const node = document.createElementNS(ns, tag)
    node.getBoundingClientRect = () => new DOMRect(0, 0, width, height)
    node.append(...children)
    return node
  }
  // render a probe widget whose component appends `nodes`, then export it
  const render_with = async (spec_extra: object, nodes: Element[]) => {
    const element = document.createElement(`div`)
    document.body.append(element) // styles compute for attached nodes only
    WIDGETS.export_probe = { ...WIDGETS.scatter_plot, ...spec_extra }
    load_component.export_probe = async () => ({ default: () => element.append(...nodes) })
    const model = new MockModel({ widget_type: `export_probe`, series: [], _synced_keys: [] })
    const dispose = await render(model, element)
    return { dispose, exported: () => anywidget_module.export_svg(element) }
  }

  test(`serializes the largest SVG, not icons, through the in-app serializer`, async () => {
    const icon = sized(`svg`, [12, 12])
    icon.setAttribute(`id`, `icon`)
    const dot = sized(`circle`, [2, 2])
    dot.setAttribute(`cx`, `1.23456`)
    dot.setAttribute(`data-idx`, `0`)
    const chart = sized(`svg`, [200, 100], dot)
    chart.setAttribute(`viewBox`, `0 0 200 100`)
    chart.setAttribute(`aria-label`, `Bar chart`)
    const { dispose, exported } = await render_with({}, [icon, chart])
    const markup = await exported()
    expect(markup.startsWith(`<?xml version="1.0" encoding="UTF-8"?>\n<svg`)).toBe(true)
    // sized, rounded and stripped of interaction attributes by export_figure, the accessible
    // name kept as a <title>
    expect(markup).toContain(`width="200"`)
    expect(markup).toContain(`cx="1.23"`)
    expect(markup).not.toMatch(/icon|data-idx|aria-label/)
    expect(markup).toContain(`<title>Bar chart</title>`)
    dispose()
    await expect(exported()).rejects.toThrow(`No rendered MatterViz widget`)
  })

  test(`HTML figures are redrawn as SVG`, async () => {
    // a tile-sized inset SVG must not be taken for the figure, nor a sibling the
    // component's own Export pane leaves out
    const grid = sized(`div`, [300, 200], sized(`svg`, [40, 40]))
    grid.classList.add(`figure`)
    const { exported } = await render_with({ html_figure: `.figure` }, [
      sized(`div`, [500, 500]),
      grid,
    ])
    // the grid's own frame, with the inset redrawn inside it
    const markup = await exported()
    expect(markup).toContain(`viewBox="0 0 300 200"`)
    expect(markup.match(/<svg/g)).toHaveLength(2)
  })

  test(`heatmap_matrix exports what its root holds, not the root's box or the controls pane`, async () => {
    const pane = sized(`div`, [150, 80], sized(`div`, [140, 70]))
    pane.setAttribute(`data-export-exclude`, ``)
    pane.firstElementChild?.classList.add(`settings-section`, `grid`)
    pane.firstElementChild?.append(`Color scale`)
    // one colored cell: a figure that draws nothing is refused
    const cell = sized(`div`, [300, 200])
    cell.setAttribute(`style`, `background-color: rgb(1, 2, 3)`)
    const matrix = sized(`div`, [300, 200], cell)
    matrix.classList.add(`grid`)
    const area = sized(`div`, [300, 200], matrix)
    area.classList.add(`matrix-area`)
    // as HeatmapMatrix marks its root: the figure spans what it holds (the tiles, and the
    // titles and color bar happy-dom can't lay out), not the root's box
    const heatmap = sized(`div`, [320, 220], pane, area)
    heatmap.classList.add(`heatmap`)
    heatmap.setAttribute(`data-export-backdrop`, ``)
    const { html_figure } = WIDGETS.heatmap_matrix
    const { exported } = await render_with({ html_figure }, [heatmap])
    const markup = await exported()
    expect(markup).toContain(`viewBox="0 0 300 200"`)
    expect(markup).not.toContain(`Color scale`)
  })

  // the build entry (index.ts) lazy-loads anywidget.ts so anywidget's 2 s _esm import timeout
  // only covers a tiny module
  test(`the build entry delegates render, export_svg and the model contracts`, async () => {
    const entry = await import(`../../extensions/anywidget/index.ts`)
    const element = document.createElement(`div`)
    WIDGETS.export_probe = WIDGETS.scatter_plot
    load_component.export_probe = async () => ({
      default: () => element.append(sized(`svg`, [200, 100])),
    })
    const model = new MockModel({ widget_type: `export_probe`, series: [], _synced_keys: [] })
    const dispose = (await entry.default.render({
      model: as_model(model),
      el: element,
    } as never)) as () => void
    expect(listener_count(model)).toBeGreaterThan(0)
    await expect(entry.export_svg(element, 300)).resolves.toMatch(/^<\?xml[\s\S]*<svg/)
    expect(await entry.widget_model_keys()).toBe(WIDGET_MODEL_KEYS)
    expect(await entry.widget_model_meta()).toBe(WIDGET_MODEL_META)
    expect(await entry.widget_model_targets()).toBe(WIDGET_MODEL_TARGETS)
    expect(await entry.standalone()).toBe(standalone)
    dispose()
    expect(listener_count(model)).toBe(0)
    await expect(entry.export_svg(element)).rejects.toThrow(`No rendered MatterViz widget`)
  })

  const canvas = () => sized(`canvas`, [200, 100])
  test.each([
    [
      `a canvas beside the SVG`,
      {},
      () => [sized(`svg`, [200, 100]), canvas()],
      `canvas content`,
    ],
    [
      `a canvas inside an HTML figure`,
      { html_figure: `div` },
      () => [sized(`div`, [200, 100], canvas())],
      `canvas content`,
    ],
    [`no SVG`, {}, () => [], `no <svg> figure`],
    [`a missing HTML figure`, { html_figure: `.figure` }, () => [], `no .figure figure`],
    // canvas markers: exported as an image
    [
      `a canvas in the SVG's foreignObject`,
      {},
      () => [sized(`svg`, [200, 100], sized(`foreignObject`, [200, 100], canvas()))],
      null,
    ],
  ])(`%s`, async (_label, spec_extra, nodes, message) => {
    const { exported } = await render_with(spec_extra, nodes())
    if (message)
      await expect(exported()).rejects.toThrow(`MatterViz export_probe renders ${message}`)
    else expect(await exported()).toContain(`<svg`)
  })
})

describe(`standalone mount and headless capture`, () => {
  // happy-dom has no WebGL: canvases hand out a fake context whose loss the tests see. Set before
  // the first capture, which wraps getContext to track the contexts a widget creates
  const native_get_context = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    `getContext`,
  )
  const lost: unknown[] = []
  const get_context_calls: HTMLCanvasElement[] = []
  beforeAll(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, `getContext`, {
      configurable: true,
      value(this: HTMLCanvasElement, kind: string) {
        get_context_calls.push(this)
        const lose = { loseContext: () => lost.push(ctx) }
        const ctx = { canvas: this, getExtension: () => lose }
        return kind.includes(`webgl`) ? ctx : null
      },
    })
  })
  afterEach(() => {
    standalone.unmount()
    delete WIDGETS.capture_probe
    delete load_component.capture_probe
  })
  afterAll(() => {
    if (native_get_context)
      Object.defineProperty(HTMLCanvasElement.prototype, `getContext`, native_get_context)
  })
  // happy-dom lays nothing out, so a node reports the given size
  const laid_out = <T extends Element>(node: T, [width, height]: [number, number]): T => {
    node.getBoundingClientRect = () => new DOMRect(0, 0, width, height)
    return node
  }
  const svg = () => document.createElementNS(`http://www.w3.org/2000/svg`, `svg`)
  // a probe widget whose component runs `paint` on the root it mounts into
  const register = (spec_extra: object, paint: (root: HTMLElement) => void) => {
    WIDGETS.capture_probe = { data_keys: ``, drive: [], ...spec_extra }
    load_component.capture_probe = async () => ({
      default: () => {
        const root = document.querySelector(`#widget-root`)
        if (root instanceof HTMLElement) paint(root)
      },
    })
  }
  // one probe, or one per entry of a list of traits
  const capture = (max_wait: number, traits: object | object[] = {}, options: object = {}) =>
    standalone.capture(
      [traits]
        .flat()
        .map((own) => ({ widget_type: `capture_probe`, _synced_keys: [], ...own })),
      { max_wait, width: null, height: null, transparent: false, ...options },
    )

  test(`mount revives base64 binary envelopes wherever they sit and returns the disposer`, async () => {
    register({}, (root) => root.append(svg()))
    const envelope = () => ({
      format: `matterviz-binary-v1`,
      arrays: { values: { dtype: `uint8`, shape: [2], data: btoa(`\u0001\u0002`) } },
    })
    const [top, nested] = [envelope(), envelope()]
    const traits = {
      widget_type: `capture_probe`,
      _synced_keys: [],
      series: [top],
      deep: { list: [nested] },
      label: `AQI=`,
    }
    const dispose = await standalone.mount(document.createElement(`div`), traits)
    const bytes = (data: unknown) =>
      data instanceof DataView ? [...new Uint8Array(data.buffer)] : data
    expect([top, nested].map(({ arrays }) => bytes(arrays.values.data))).toStrictEqual([
      [1, 2],
      [1, 2],
    ])
    expect(traits.label).toBe(`AQI=`) // base64-looking strings outside envelopes stay
    dispose()
  })

  // painted at once, but marked busy for `ms`
  const busy_for = (ms: number) => (root: HTMLElement) => {
    const wrapper = document.createElement(`div`)
    wrapper.setAttribute(`aria-busy`, `true`)
    wrapper.append(svg())
    root.append(wrapper)
    if (Number.isFinite(ms)) setTimeout(() => wrapper.setAttribute(`aria-busy`, `false`), ms)
  }
  // painted at once, then a DOM change every 20 ms for `ms`
  const changing_for = (ms: number) => (root: HTMLElement) => {
    const node = svg()
    root.append(node)
    const start = Date.now()
    const timer = setInterval(() => {
      node.setAttribute(`width`, `${Date.now()}`)
      if (Date.now() - start > ms) clearInterval(timer)
    }, 20)
    onTestFinished(() => clearInterval(timer))
  }
  const html_figure = (root: HTMLElement) => {
    const figure = laid_out(document.createElement(`div`), [300, 200])
    figure.className = `figure`
    root.append(figure)
  }
  // dispatched after mount, as by a crashing $effect or a stray promise
  const dispatch_later = (event: Event) => () =>
    setTimeout(() => window.dispatchEvent(event), 0)
  const error_event = new ErrorEvent(`error`, { error: new Error(`async boom`) })
  const rejection = Object.assign(new Event(`unhandledrejection`), {
    reason: new Error(`rejected boom`),
  })
  test.each([
    [`waits while the widget is busy`, {}, busy_for(1000), 1000, null],
    [`waits until the widget stops changing`, {}, changing_for(300), 300, null],
    [`gives up on a widget that never stops changing`, {}, changing_for(5000), 500, null],
    [`accepts a laid-out HTML figure`, { html_figure: `.figure` }, html_figure, 0, null],
    [
      `reports a widget busy past max_wait`,
      {},
      busy_for(Infinity),
      400,
      `Widget still busy (loading spinner or aria-busy) after 400ms`,
    ],
    [
      `reports a widget that paints nothing`,
      {},
      () => {},
      400,
      `No capturable content (canvas, SVG or HTML figure) after 400ms`,
    ],
    [
      `fails on an uncaught error`,
      {},
      dispatch_later(error_event),
      0,
      `Uncaught Error: async boom`,
    ],
    [
      `fails on an unhandled rejection`,
      {},
      dispatch_later(rejection),
      0,
      `Uncaught Error: rejected boom`,
    ],
    [
      `reports a failing mount`,
      {},
      () => {
        throw new Error(`mount boom`)
      },
      0,
      `Error: mount boom`,
    ],
  ])(`capture %s`, async (_label, spec_extra, paint, min_ms, expected) => {
    register(spec_extra, paint)
    // happy-dom's animation frames follow each other at once
    const raf = vi.spyOn(globalThis, `requestAnimationFrame`)
    raf.mockImplementation((callback) => setTimeout(callback, 16))
    const start = Date.now()
    const error = await capture(expected === null ? 3000 : 400)
    // first line: Svelte's dev build appends the component stack to errors thrown in mount
    expect(error?.split(`\n`)[0] ?? null).toBe(expected)
    const took = Date.now() - start
    expect(took).toBeGreaterThanOrEqual(min_ms)
    expect(took).toBeLessThan(min_ms + 1000)
  })

  // the root's width and height (explicit, else the widget css's, else 800x600) and theme
  // tokens (--text-color, --scene-bg). The widget's css is the widget's alone, where it
  // overrides them: also on the root, its padding and border applied twice
  const [gray, clear] = [`#808080`, `transparent`]
  test.each([
    [undefined, null, null, false, [`800px`, `600px`, ``, ``]],
    [`width: 500px; height: 300px;`, null, null, true, [`500px`, `300px`, gray, clear]],
    [`height: 400px`, null, null, false, [`800px`, `400px`, ``, ``]],
    [`  width: 400px;height:300px`, null, null, false, [`400px`, `300px`, ``, ``]],
    [`min-width: 4px; max-height: 1px`, null, null, true, [`800px`, `600px`, gray, clear]],
    [`width: 500px`, 1200, null, false, [`1200px`, `600px`, ``, ``]],
    [`width: 500px`, null, 900, true, [`500px`, `900px`, gray, clear]],
    [`width: 5px; height: 5px`, 1200, 900, false, [`1200px`, `900px`, ``, ``]],
    [`--scene-bg: white; padding: 9px`, null, null, true, [`800px`, `600px`, gray, clear]],
  ])(
    `capture styles the root: css %j, width %j, height %j, transparent %j`,
    async (css, width, height, transparent, expected) => {
      const seen: unknown[] = []
      const interactions = (model: { get: (key: string) => unknown }) => {
        seen.push(model.get(`css`), model.get(`show_controls`))
        return {}
      }
      // a throwing mount ends the capture at once, the root styled and the model read
      register({ interactions }, () => {
        throw new Error(`stop`)
      })
      const traits = { css, show_controls: true }
      expect(await capture(400, traits, { width, height, transparent })).toMatch(
        /^Error: stop/,
      )
      const root_style = document.querySelector<HTMLElement>(`#widget-root`)?.style
      const props = [`width`, `height`, `--text-color`, `--scene-bg`]
      expect(props.map((prop) => root_style?.getPropertyValue(prop))).toStrictEqual(expected)
      // the widget fills the root with its controls hidden; the caller's traits stay
      const fill = `width: 100%; height: 100%; box-sizing: border-box; margin: 0`
      expect(seen).toStrictEqual([`${css ?? ``}; ${fill}`, false])
      expect(root_style?.padding).toBe(``)
      expect(traits).toStrictEqual({ css, show_controls: true })
    },
  )

  // Python's grid markup: a cell that isn't ready holds the capture back, a height is optional
  test(`capture fills a grid's panels in order and waits for them all`, async () => {
    const seen: unknown[] = []
    const interactions = (model: { get: (key: string) => unknown }) => {
      seen.push(model.get(`css`))
      return {}
    }
    const body = `<div class="grid"><div class="panel"></div><div class="panel"></div></div>`
    const traits = [`red`, `blue`].map((color) => ({ css: `color: ${color}; height: 90px` }))
    const grid = (height: number | null) => capture(400, traits, { width: 700, height, body })
    const painted = (n_panels: number) => () => {
      const panels = [...document.querySelectorAll(`#widget-root .panel`)]
      const last = panels.findLastIndex((panel) =>
        panel.classList.contains(`matterviz-widget`),
      )
      if (last < n_panels) panels[last]?.append(svg())
    }
    register({ interactions }, painted(1))
    expect(await grid(null)).toBe(
      `No capturable content (canvas, SVG or HTML figure) after 400ms`,
    )
    register({}, painted(2))
    expect(await grid(null)).toBeNull()
    expect(seen).toStrictEqual([
      expect.stringContaining(`red`),
      expect.stringContaining(`blue`),
    ])
    const root_size = () => {
      const { width, height } = doc_query(`#widget-root`).style
      return [width, height]
    }
    expect(root_size()).toStrictEqual([`700px`, `auto`])
    expect(await grid(300)).toBeNull()
    expect(root_size()).toStrictEqual([`700px`, `300px`])
  })

  test(`mark_webgl marks widgets with WebGL canvases and unmount frees their contexts, creating none`, async () => {
    const [gl_canvas, bare] = [0, 1].map(() =>
      laid_out(document.createElement(`canvas`), [200, 100]),
    )
    register({}, (root) => {
      root.append(gl_canvas, bare)
      gl_canvas.getContext(`webgl2`)
    })
    get_context_calls.length = 0
    lost.length = 0
    expect(await capture(3000)).toBeNull()
    standalone.mark_webgl()
    expect(document.querySelectorAll(`#widget-root[data-webgl]`)).toHaveLength(1)
    expect(await standalone.capture_svg(72, true)).toStrictEqual({
      error: expect.stringContaining(`canvas content, which has no vector form`),
    })
    standalone.unmount()
    expect(lost).toHaveLength(1)
    expect(get_context_calls).toStrictEqual([gl_canvas]) // none on the bare canvas
  })
})
