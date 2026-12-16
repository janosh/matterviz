import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vite-plus/test'

// build/widget-model-schema.json is typed from the components' declarations in dist/ at build
// time, so CI runs this after the anywidget build (publint job); the unit shards skip it
const build_dir = resolve(import.meta.dirname, `../../extensions/anywidget/build`)
const schema_path = `${build_dir}/widget-model-schema.json`
const has_build = existsSync(schema_path)
if (!has_build) {
  if (process.env.CI) throw new Error(`${schema_path} missing: run pnpm build:anywidget first`)
  console.warn(
    `anywidget not built: skipping widget-model-schema checks (pnpm build:anywidget)`,
  )
}

type KeySchema = {
  type: string[]
  enum?: string[]
  enum_keys?: string[]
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
    expect(Object.keys(schema).toSorted()).toEqual(Object.keys(model_keys).toSorted())
    for (const [widget_type, keys] of Object.entries(model_keys)) {
      const { keys: key_schemas, data_keys, ...rest } = schema[widget_type]
      expect(Object.keys(key_schemas).toSorted(), widget_type).toEqual(keys.toSorted())
      expect(
        data_keys.filter((key) => !keys.includes(key)),
        widget_type,
      ).toEqual([])
      expect(
        Object.keys(rest).filter((key) => key !== `doc`),
        widget_type,
      ).toEqual([])
    }
    // positional data keys in constructor order, a docstring where the wrapper is generated whole
    expect(schema.eos_plot.data_keys).toEqual([`volumes`, `energies`])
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
    [`scatter_plot`, `x_range`, { type: [`array`] }],
    // nullable_prop: None hides the bar, so the wrapper's default is {} instead
    [`scatter_plot`, `color_bar`, { type: [`object`, `null`], default: {} }],
    [`scatter_plot`, `size_legend`, { type: [`object`, `null`], default: {} }],
    // closed string sets also under the keys of the object form taking only them
    [
      `structure`,
      `show_controls`,
      {
        type: [`string`, `boolean`, `object`],
        enum: [`always`, `hover`, `never`],
        enum_keys: [`mode`],
      },
    ],
    // index and count keys are integers (TS has only number)
    [`structure`, `hovered_site_idx`, { type: [`integer`, `null`], minimum: 0 }],
    [`rdf_plot`, `n_bins`, { type: [`integer`], minimum: 1 }],
    [`treemap`, `max_depth`, { type: [`integer`], minimum: 0 }],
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
    // a list in JSON, the Set the component takes in the bundle
    [`structure`, `hidden_elements`, { type: [`array`] }],
  ])(`%s.%s is %j`, (widget_type, key, expected) => {
    expect(schema[widget_type].keys[key]).toEqual(expected)
  })

  test(`enum_keys are the scheme of color scales and the mode of show_controls`, () => {
    const enum_keys = new Set<string>()
    for (const { keys } of Object.values(schema)) {
      for (const [key, spec] of Object.entries(keys)) {
        if (spec.enum_keys) enum_keys.add(`${key}: ${spec.enum_keys}`)
      }
    }
    expect([...enum_keys].toSorted()).toEqual([
      `bond_color_scale: scheme`,
      `color_scale: scheme`,
      `show_controls: mode`,
    ])
    expect(schema.heatmap_matrix.keys.color_scale.enum).toContain(`interpolateViridis`)
  })

  test(`descriptors list JSON kinds in a fixed order, enums only for strings`, () => {
    const kinds = [`string`, `number`, `integer`, `boolean`, `object`, `array`, `null`]
    for (const [widget_type, { keys }] of Object.entries(schema)) {
      for (const [key, spec] of Object.entries(keys)) {
        const {
          type,
          enum: values,
          enum_keys,
          minimum,
          default: _default,
          output,
          ...rest
        } = spec
        const where = `${widget_type}.${key}`
        expect(rest, where).toEqual({})
        expect([undefined, true], where).toContain(output)
        // keys of the object form take the string enum
        if (enum_keys)
          expect([type.includes(`object`), Boolean(values)], where).toEqual([true, true])
        // integer replaces number and always has a minimum
        expect(type.includes(`integer`), where).toBe(minimum !== undefined)
        expect(type.includes(`integer`) && type.includes(`number`), where).toBe(false)
        expect(type.length, where).toBeGreaterThan(0)
        expect(type, where).toEqual(kinds.filter((kind) => type.includes(kind)))
        if (values) {
          expect(type, where).toContain(`string`)
          expect(values, where).toEqual([...new Set(values)].toSorted())
        }
      }
    }
  })
})
