import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vite-plus/test'

// Checks the anywidget build/, whose widget-model-schema.json is typed from the components'
// declarations in dist/ at build time, so CI and publish run this after the anywidget build;
// the unit shards skip it
const build_dir = resolve(import.meta.dirname, `../../extensions/anywidget/build`)
const schema_path = `${build_dir}/widget-model-schema.json`
const has_build = existsSync(schema_path)
if (!has_build) {
  if (process.env.CI)
    throw new Error(`${schema_path} missing: run vp run build:anywidget first`)
  console.warn(`anywidget not built: skipping anywidget build checks (vp run build:anywidget)`)
}

// Fresh bundles are ~5.65 MB, with inline workers and Moyo's base64 WASM (~0.98 MB), so a
// bigger one likely bundled a dependency by mistake. The split entry only imports the widget
// code (~0.4 KB): anywidget fails a widget whose _esm takes over 2 s to import
describe.runIf(has_build)(`anywidget bundle`, () => {
  test.each([
    [`matterviz.js`, 1_000_000, 5_850_000],
    [`split/matterviz.js`, 100, 2000],
  ])(`%s is between %d and %d bytes`, (file, min_bytes, max_bytes) => {
    const { size } = statSync(`${build_dir}/${file}`)
    expect(size).toBeGreaterThan(min_bytes)
    expect(size).toBeLessThan(max_bytes)
  })
  // all CSS lives in the JS (vite.config.ts' register_css)
  test(`emits no CSS files`, () => {
    const files = readdirSync(build_dir, { recursive: true, encoding: `utf8` })
    expect(files.filter((file) => file.endsWith(`.css`))).toStrictEqual([])
  })
})

type OptionRule = {
  kinds?: string[]
  type?: string
  values?: string[]
  lengths?: number[]
  items?: OptionRule
}
type KeySchema = {
  format?: string
  type: string[]
  enum?: string[]
  options?: OptionRule
  minimum?: number
  default?: unknown
  output?: true
}
type WidgetSchema = { doc?: string; data_keys: string[]; keys: Record<string, KeySchema> }
const read_json = (name: string): unknown =>
  has_build ? JSON.parse(readFileSync(`${build_dir}/${name}`, `utf8`)) : {}

describe.runIf(has_build)(`widget-model-schema.json`, () => {
  const schema = read_json(`widget-model-schema.json`) as Record<string, WidgetSchema>
  const model_keys = read_json(`widget-model-keys.json`) as Record<string, string[]>

  // the build throws on a model key it can't type, so no key is omitted
  test(`describes exactly the keys of widget-model-keys.json`, () => {
    expect(Object.keys(schema).toSorted()).toStrictEqual(Object.keys(model_keys).toSorted())
    for (const [widget_type, keys] of Object.entries(model_keys)) {
      const { keys: key_schemas, data_keys, ...rest } = schema[widget_type]
      expect(Object.keys(key_schemas).toSorted(), widget_type).toStrictEqual(keys.toSorted())
      expect(
        data_keys.filter((key) => !keys.includes(key)),
        widget_type,
      ).toStrictEqual([])
      expect(
        Object.keys(rest).filter((key) => key !== `doc`),
        widget_type,
      ).toStrictEqual([])
    }
    // positional data keys in constructor order, a docstring where the wrapper is generated whole
    expect(schema.eos_plot.data_keys).toStrictEqual([`volumes`, `energies`])
    expect(schema.eos_plot.doc).toMatch(/^Fit and plot an equation of state/)
    expect(schema.structure.doc).toBeUndefined()
  })

  test.each([
    [
      `structure`,
      `cell_type`,
      { type: [`string`], enum: [`conventional`, `original`, `primitive`] },
    ],
    [
      `scatter_plot_3d`,
      `camera_projection`,
      { type: [`string`], enum: [`orthographic`, `perspective`] },
    ],
    [
      `brillouin_zone`,
      `camera_projection`,
      { type: [`string`], enum: [`orthographic`, `perspective`] },
    ],
    // scene props, typed through Structure's scene_props
    [`structure`, `atom_radius`, { type: [`number`] }],
    [`trajectory`, `show_atoms`, { type: [`boolean`] }],
    [`convex_hull`, `show_stable`, { type: [`boolean`] }],
    // folded into x_axis.range
    [
      `scatter_plot`,
      `x_range`,
      {
        type: [`array`],
        options: { kinds: [`array`], lengths: [2], items: { kinds: [`number`] } },
      },
    ],
    // nullable_prop: None hides the bar, so the wrapper's default is {} instead
    [
      `scatter_plot`,
      `color_bar`,
      {
        type: [`object`, `null`],
        default: {},
        options: { kinds: [`object`], type: `scatter_plot.color_bar` },
      },
    ],
    [
      `scatter_plot`,
      `size_legend`,
      {
        type: [`object`, `null`],
        default: {},
        options: { kinds: [`object`], type: `scatter_plot.size_legend` },
      },
    ],
    [
      `structure`,
      `show_controls`,
      {
        type: [`string`, `boolean`, `object`],
        enum: [`always`, `hover`, `never`],
        options: { kinds: [`string`, `boolean`, `object`], type: `structure.show_controls` },
      },
    ],
    // index and count keys are integers (TS has only number)
    [`structure`, `hovered_site_idx`, { type: [`integer`, `null`], minimum: 0 }],
    [`rdf_plot`, `n_bins`, { type: [`integer`], minimum: 1 }],
    [`treemap`, `max_depth`, { type: [`integer`], minimum: 0 }],
    [`topology_plot`, `depth`, { type: [`integer`], minimum: 1 }],
    // declared by the transforming derived prop
    [`structure`, `volumetric_data`, { type: [`object`, `array`] }],
    // every component takes css as its root's style, sized by it instead of pixel props
    [`structure`, `css`, { type: [`string`, `null`] }],
    [`chem_pot_diagram`, `css`, { type: [`string`, `null`] }],
    [`chem_pot_diagram`, `width`, undefined],
    // a key the component doesn't read is absent, so a wrapper has no trait for it
    [`composition`, `show_controls`, undefined],
    // only the bundle writes an output; Python sets active_point to select a point
    [`wulff_shape`, `wulff_data`, { type: [`object`, `null`], output: true }],
    [`eos_plot`, `fits`, { type: [`array`, `null`], output: true }],
    [`scatter_plot`, `hovered_point`, { type: [`object`, `null`], output: true }],
    [`scatter_plot`, `active_point`, { type: [`object`, `null`] }],
    // rules for list items and the values of free keys
    [
      `scatter_plot`,
      `series`,
      {
        type: [`array`],
        options: {
          kinds: [`array`],
          items: { kinds: [`object`], type: `scatter_plot.series[]` },
        },
      },
    ],
    // a list in JSON, the Set the component takes in the bundle
    [`structure`, `hidden_elements`, { type: [`array`] }],
  ])(`%s.%s is %j`, (widget_type, key, expected) => {
    expect(schema[widget_type].keys[key]).toStrictEqual(expected)
  })

  // what Python rejects options by
  test(`option types list the keys, words, kinds and lengths of nested options`, () => {
    const types = read_json(`widget-option-types.json`) as Record<
      string,
      { keys: Record<string, OptionRule>; required?: string[][] }
    >
    expect(types[`scatter_plot.title.font`]).toStrictEqual({
      keys: expect.objectContaining({ font_size: expect.any(Object) }),
    })
    // any one list of keys does, here of a region between curves or of a polygon
    expect(types[`scatter_plot.fill_regions[]`].required).toStrictEqual([
      [`lower`, `upper`],
      [`polygon`],
    ])
    // numbers of any count are data, checked where Python converts them
    expect(types[`scatter_plot.series[]`].keys.y).toStrictEqual({ kinds: [`array`] })
    expect(types[`box_plot.series[]`].keys.clip).toStrictEqual({
      kinds: [`array`],
      lengths: [2],
      items: { kinds: [`number`] },
    })
    expect(types[`scatter_plot.x2_axis`].keys.scale_type.values).toContain(`log`)
    expect(types[`structure.slice_settings`].keys.symmetric).toStrictEqual({
      kinds: [`string`, `boolean`],
      values: [`auto`],
    })
    expect(types[`structure.vector_configs[]`].keys).toHaveProperty(`color`)
    // every rule names an existing type
    for (let rule of Object.values(types).flatMap(({ keys }) => Object.values(keys))) {
      while (rule.items) rule = rule.items
      if (rule.type) expect(types).toHaveProperty([rule.type])
    }
    expect(schema.heatmap_matrix.keys.color_scale.enum).toContain(`interpolateViridis`)
  })

  // the keys Python converts pymatgen, ASE and other objects for, by the props' TS types
  test(`format marks the props taking structures and phase entries`, () => {
    const formats = Object.entries(schema).flatMap(([widget_type, { keys }]) =>
      Object.entries(keys).flatMap(([key, { format }]) =>
        format ? [[`${widget_type}.${key}`, format]] : [],
      ),
    )
    const expected = {
      structure: `structure.structure structure_diff.reference structure_diff.target`,
      crystal: `bands_and_dos.structure brillouin_zone.structure wulff_shape.structure
        saed_pattern.structure`,
      crystals: `rdf_plot.structures pdf_plot.structures`,
      structures: `xrd.structures bond_angle_plot.structures topology_plot.structures
        coordination_bar_plot.structures coordination_cutoff_plot.structures
        spacegroup_bar.structures spacegroup_sunburst.structures`,
      phase_entries: `convex_hull.entries chem_pot_diagram.entries
        ternary_phase_diagram.entries`,
    }
    expect(Object.fromEntries(formats)).toStrictEqual(
      Object.fromEntries(
        Object.entries(expected).flatMap(([format, keys]) =>
          keys.split(/\s+/).map((key) => [key, format]),
        ),
      ),
    )
  })

  test(`descriptors list JSON kinds in a fixed order, enums only for strings`, () => {
    const kinds = [`string`, `number`, `integer`, `boolean`, `object`, `array`, `null`]
    for (const [widget_type, { keys }] of Object.entries(schema)) {
      for (const [key, spec] of Object.entries(keys)) {
        const {
          type,
          enum: values,
          options,
          minimum,
          default: _default,
          output,
          format: _format,
          ...rest
        } = spec
        const where = `${widget_type}.${key}`
        expect(rest, where).toStrictEqual({})
        expect([undefined, true], where).toContain(output)
        if (options) expect(type.join(`,`), where).toMatch(/object|array/)
        // integer replaces number and always has a minimum
        expect(type.includes(`integer`), where).toBe(minimum !== undefined)
        expect(type.includes(`integer`) && type.includes(`number`), where).toBe(false)
        expect(type.length, where).toBeGreaterThan(0)
        expect(type, where).toStrictEqual(kinds.filter((kind) => type.includes(kind)))
        if (values) {
          expect(type, where).toContain(`string`)
          expect(values, where).toStrictEqual([...new Set(values)].toSorted())
        }
      }
    }
  })
})
