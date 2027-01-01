import { DEFAULTS, SETTINGS_CONFIG } from '#lib/settings.ts'
import { theme_state } from '#lib/state.svelte.ts'
import {
  create_structure_view_state,
  load_structure_view_state,
  save_structure_view_state,
  serialize_structure_view_state,
  STRUCTURE_VIEW_STATE_STORAGE_KEY,
} from '#lib/settings/viewer-state.ts'
import type { AnyStructure } from '#lib'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import type { StructureSettings } from '#lib/structure/index.ts'
import { make_site } from '#lib/structure/site.ts'
import { default_vector_configs } from '#lib/structure/vectors.ts'
import StructureControls from '#lib/structure/StructureControls.svelte'
import type { AtomColorConfig } from '#lib/structure/atom-properties.ts'
import {
  DEFAULT_ATOM_COLOR_CONFIG,
  next_atom_color_config,
} from '#lib/structure/atom-properties.ts'
import { CNA_TYPE_PROPERTY } from '#lib/structure-id/compute-structure-id.ts'
import type { TrajectoryPositionStream } from '#lib/trajectory/index.ts'
import { create_numeric_md_frame, FrameView } from '#lib/trajectory/frame.ts'
import { type ComponentProps, flushSync, mount, tick, unmount } from 'svelte'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  type_into,
  bind_props,
  doc_query,
  expect_labelled_settings_grid,
  fire,
  query,
  trigger_resize_observer,
  set_input,
  set_select,
  settle_imports,
} from '../setup.ts'
import {
  cubic_matrix,
  IDENTITY_MATRIX3,
  make_crystal,
  make_position_stream,
  simple_structure,
} from '../test-fixtures.ts'

type ControlsProps = Omit<ComponentProps<typeof StructureControls>, `scene_props`> & {
  scene_props?: Partial<StructureSettings>
}
// scene_props is edited in place, so tests that don't supply one still get a reactive object.
// Object.assign (not a spread) keeps bind_props getters live.
const mount_controls = async (props: ControlsProps): Promise<HTMLElement> => {
  const target = document.createElement(`div`)
  document.body.append(target)
  const fallback_scene_props = $state<Partial<StructureSettings>>({})
  const scene_props = props.scene_props ?? fallback_scene_props
  const props_with_scene = Object.assign(props, { scene_props })
  const controls = mount(StructureControls, { target, props: props_with_scene })
  onTestFinished(() => unmount(controls)) // else its debounced save lands in the next test
  await settle_imports()
  return target
}
const mount_bound_controls = (
  state: Record<string, unknown>,
  props: ControlsProps = {},
): Promise<HTMLElement> =>
  mount_controls(
    bind_props({ structure: simple_structure, controls_open: true, ...props }, state),
  )
// A plain accessor object (not a proxy) so bind_props can add getters beside scene_props
const scene_state = (initial: Partial<StructureSettings>) => {
  let scene_props = $state(initial)
  return {
    get scene_props() {
      return scene_props
    },
    set scene_props(value) {
      scene_props = value
    },
  }
}
// atom_color_config as a raw (unproxied) accessor, so a custom color_fn stays as given
const color_config_state = (initial: AtomColorConfig) => {
  let atom_color_config = $state.raw(initial)
  return {
    get atom_color_config() {
      return atom_color_config
    },
    set atom_color_config(value) {
      atom_color_config = value
    },
  }
}
// commit a field's value, pick an option in a row's <select>, or click a
// row's reset button, and flush the update
const commit_value = (
  field: HTMLInputElement | HTMLSelectElement,
  value: string,
): Promise<void> => {
  field.value = value
  return fire(field, new Event(`change`, { bubbles: true }))
}
const choose = async (key: string, value: string): Promise<void> => {
  set_select(doc_query(`[data-key="${key}"] select`), value)
  await tick()
}
const reset_row = (key: string): Promise<void> =>
  fire(doc_query(`[data-key="${key}"] .setting-reset-button`))
const find_label = (root: ParentNode, text: string, exact = false) =>
  [...root.querySelectorAll(`label`)].find((label) =>
    exact ? label.textContent?.trim() === text : label.textContent?.includes(text),
  )
// jsdom has no file picker, so hand the input a FileList stand-in and fire the change it would.
// The handler reads the file asynchronously, so settle on the status line it writes at the end
// rather than on anything it does before awaiting.
const import_settings_file = async (
  target: HTMLElement,
  contents: string,
  expect_status: RegExp,
  name = `shared-view.json`,
): Promise<void> => {
  const input = doc_query<HTMLInputElement>(`input[aria-label="Import viewer settings JSON"]`)
  const file = new File([], name)
  Object.defineProperty(file, `text`, { value: () => Promise.resolve(contents) })
  Object.defineProperty(input, `files`, { configurable: true, value: [file] })
  input.dispatchEvent(new Event(`change`, { bubbles: true }))
  await vi.waitFor(() => {
    expect(target.querySelector(`small.settings-import-status`)?.textContent).toMatch(
      expect_status,
    )
  })
}
// simple_structure with extra properties on every site
const with_site_props = (properties: Record<string, unknown>): AnyStructure => ({
  ...simple_structure,
  sites: simple_structure.sites.map((site) => ({
    ...site,
    properties: { ...site.properties, ...properties },
  })),
})
// two vector site properties, so the Site vectors section and its per-key scale inputs render
const vector_structure = with_site_props({ force: [0.1, 0, 0], magmom: [0, 0.2, 0] })

// three frames of one stationary H atom: enough for the trail-length controls to appear
const trail_stream = (): TrajectoryPositionStream =>
  make_position_stream(
    Array.from({ length: 3 }, () => [[0, 0, 0]]),
    [`H`],
    {
      lattice_matrices: Array.from({ length: 3 }, () => IDENTITY_MATRIX3),
      pbc: [false, false, false],
      coords_unwrapped: true,
    },
  )

describe(`StructureControls inputs`, () => {
  test(`supercell input flags invalid values, applies on change (not per keystroke) and stays editable`, async () => {
    const state = $state({ supercell_scaling: `invalid` })
    await mount_bound_controls(state)
    const input = doc_query<HTMLInputElement>(`input[placeholder="1x1x1"]`)
    const expect_validity = (invalid: boolean, title: string) => {
      expect(input.getAttribute(`aria-invalid`)).toBe(String(invalid))
      const error_message = document.querySelector(`[data-testid="supercell-input-error"]`)
      expect(error_message !== null).toBe(invalid)
      expect(input.title).toContain(title)
    }
    expect_validity(true, `Invalid format. Use "2x2x2", "3x1x2", or "2"`)
    set_input(input, `3`) // a valid prefix of 3x1x1 must not start a 27-tile build
    await tick()
    expect(state.supercell_scaling).toBe(`invalid`)
    expect(input.disabled).toBe(false)
    set_input(input, `3x1x1`)
    input.dispatchEvent(new Event(`change`, { bubbles: true }))
    await tick()
    expect(state.supercell_scaling).toBe(`3x1x1`)
    expect_validity(false, `Valid supercell scaling: 3x1x1`)
    set_input(input, `3x`) // invalid drafts are never applied
    input.dispatchEvent(new Event(`change`, { bubbles: true }))
    expect(state.supercell_scaling).toBe(`3x1x1`)
  })

  // Cell styling/tiling needs a lattice; image/vector controls and reduction need periodicity.
  const h_box = (pbc: [boolean, boolean, boolean]) =>
    make_crystal(cubic_matrix(10), [[`H`, [0, 0, 0]]], { pbc })
  const with_matrix = (matrix: Matrix3x3): AnyStructure => ({
    ...simple_structure,
    lattice: { ...make_crystal(1, []).lattice, matrix },
  })
  // oxfmt-ignore
  test.each<[string, AnyStructure | undefined, boolean, boolean]>([
    [`structure without lattice`, { id: `test_no_lattice`, sites: simple_structure.sites }, false, false],
    [`undefined structure`, undefined, false, false],
    [`aperiodic lattice`, h_box([false, false, false]), true, false],
    [`periodic crystal`, simple_structure, true, true],
    [`slab`, h_box([true, true, false]), true, true],
    [`singular cell`, with_matrix([[1, 0, 0], [0, 1, 0], [0, 0, 0]]), true, false],
    [`nonfinite cell`, with_matrix([[NaN, 0, 0], [0, 1, 0], [0, 0, 1]]), false, false],
  ])(`lattice-dependent controls for %s`, async (_name, structure, cell_rows, reducible) => {
    await mount_controls({ structure, controls_open: true })
    const has = (selector: string) => document.querySelector(selector) !== null
    expect(has(`input[placeholder="1x1x1"]`)).toBe(cell_rows)
    expect(has(`[data-key="cell_edge_color"]`)).toBe(cell_rows)
    for (const key of [`cell_type`, `show_image_atoms`, `show_cell_vectors`])
      expect(has(`[data-key="${key}"]`), key).toBe(reducible)
    // the toggles that never depend on the cell stay put
    expect(document.querySelectorAll(`[data-key="show_atoms"]`)).toHaveLength(1)
    for (const option of document.querySelectorAll<HTMLOptionElement>(
      `[data-key="atom_color_mode"] option:disabled`,
    )) {
      const hint_id = option.getAttribute(`aria-describedby`)
      expect(hint_id).toBeTypeOf(`string`)
      expect(document.querySelector(`[id="${hint_id}"]`)?.textContent).toContain(option.title)
    }
  })

  // zone_axis_direction throws on a cell it cannot resolve; resolving it in a $derived disables
  // the button and shows why BEFORE any click. MillerIndexInput never emits `000`, so the
  // previous direction stays usable. hkl mode is covered in scene/camera-orientation.test.ts.
  // oxfmt-ignore
  test.each([
    [`a well-formed cell`, cubic_matrix(10), `001`, null],
    [`a cell with a zero c vector`, [[10, 0, 0], [0, 10, 0], [0, 0, 0]], `001`, /Degenerate uvw direction/],
    [`all-zero indices`, cubic_matrix(10), `000`, null],
  ] as [string, Matrix3x3, string, RegExp | null][])(
    `zone axis View button on %s`,
    async (_name, matrix, typed, expected_error) => {
      await mount_controls({
        structure: make_crystal(matrix, [[`H`, [0, 0, 0]]]),
        controls_open: true,
      })
      await type_into(doc_query<HTMLInputElement>(`.zone-axis .miller-input input`), typed)
      const buttons = [...document.querySelectorAll(`button`)]
      const view_button = buttons.find((btn) => btn.textContent?.trim() === `View`)
      expect(view_button?.disabled).toBe(expected_error !== null)
      const error = document.querySelector(`.zone-axis .control-error`)
      if (expected_error) expect(error?.textContent).toMatch(expected_error)
      else expect(error).toBeNull()
    },
  )

  // oxfmt-ignore
  test.each([
    { site_label_bg_color: `color-mix(in srgb, #ff0000 60%, transparent)`, expected_hex_color: `#ff0000`, expected_opacity: 0.6 },
    { site_label_bg_color: `color-mix(in srgb, #00ff00 150%, transparent)`, expected_hex_color: `#00ff00`, expected_opacity: 1 },
  ])(
    `parses and resets site label background from $site_label_bg_color`,
    async ({ site_label_bg_color, expected_hex_color, expected_opacity }) => {
      const scene_props = $state({ show_site_labels: true, site_label_bg_color })
      await mount_controls({ structure: simple_structure, controls_open: true, scene_props })

      const bg_color_input = doc_query<HTMLInputElement>(
        `input[aria-label="Site label background color hex"]`,
      )
      const opacity_input = doc_query<HTMLInputElement>(
        `[data-key="site_label_bg_opacity"] input[type="number"]`,
      )
      expect(bg_color_input.value).toBe(expected_hex_color)
      expect(opacity_input.valueAsNumber).toBe(expected_opacity)

      await type_into(bg_color_input, `#123456`)
      expect(opacity_input.valueAsNumber).toBe(expected_opacity)
      await type_into(opacity_input, `0.5`)

      await fire(doc_query(`button[aria-label="Restore labels to initial values"]`))
      // reset restores what the pane mounted with, so the two halves of the one bg string come
      // back together even though a separate row drives each
      expect(bg_color_input.value).toBe(expected_hex_color)
      expect(opacity_input.valueAsNumber).toBe(expected_opacity)
    },
  )
})

describe(`StructureControls schema rows`, () => {
  // Every uniform row is generated from SETTINGS_CONFIG: the entry's value type picks the
  // control and the control shows the bound value. Rows with accessors (the show_image_atoms
  // bindable) write back to their own target, not scene_props.
  test(`render default and explicit setting values, types and bounds`, async () => {
    const scene_props: StructureSettings = {
      show_site_labels: true,
      auto_bond_order: true,
      bond_color_mode: `custom`,
      polyhedra_color_mode: `custom`,
      polyhedra_color: `red`,
      polyhedra_neighbor_mode: `bonded`,
      bond_thickness: 0.2,
      cell_edge_color: `#123456`,
      show_cell_vectors: false,
    }
    const state = $state({
      scene_props,
      show_image_atoms: false,
      keep_molecules_whole: false,
      background_color: undefined,
    })
    const target = await mount_bound_controls(state, {
      displacement_summary: { rmsd: 0.1, max_displacement: 0.2, error: null },
    })
    expect(state.background_color).toBeUndefined()
    const row_of = (key: string) => query(target, `[data-key="${key}"]`)

    const selects = [
      [`bonding_strategy`, DEFAULTS.structure.bonding_strategy],
      [`aromatic_display`, DEFAULTS.structure.aromatic_display],
      [`polyhedra_neighbor_mode`, `bonded`],
      [`camera_projection`, DEFAULTS.structure.camera_projection],
      [`vector_color_mode`, undefined], // no vectors on this structure, so no row
      [`trajectory_line_wrap_mode`, undefined], // no trajectory stream either
    ] as const
    for (const [key, expected] of selects) {
      const select = target.querySelector<HTMLSelectElement>(`[data-key="${key}"] select`)
      expect(select?.value, key).toBe(expected)
      if (!select) continue
      expect([...select.options].map((option) => option.value)).toStrictEqual(
        Object.keys(SETTINGS_CONFIG.structure[key].enum ?? {}),
      )
    }

    const checkboxes = [
      [`auto_bond_order`, true],
      [`same_size_atoms`, false],
      [`zoom_to_cursor`, false],
      [`show_cell_vectors`, false],
      [`show_image_atoms`, false], // local bindable row
      [`keep_molecules_whole`, false], // local bindable row
      [`show_displacement_arrows`, true],
    ] as const
    for (const [key, expected] of checkboxes) {
      const checkbox = row_of(key).querySelector<HTMLInputElement>(`input[type="checkbox"]`)
      expect(checkbox?.checked, key).toBe(expected)
    }

    const swatches = [
      [`bond_color_mode`, DEFAULTS.structure.bond_color],
      [`cell_edge_color`, `#123456`],
      [`displacement_arrow_color`, DEFAULTS.structure.displacement_arrow_color],
      [`site_label_color`, `#808080`], // the theme-following default shows a neutral swatch
    ] as const
    for (const [key, expected] of swatches) {
      const swatch = row_of(key).querySelector<HTMLInputElement>(`input[type="color"]`)
      expect(swatch?.value, key).toBe(expected)
    }
    // custom polyhedra and bond color modes pair the mode select with its color swatch in
    // ONE row
    expect(row_of(`bond_color_mode`).querySelector(`select`)?.value).toBe(`custom`)
    const polyhedra_color_row = row_of(`polyhedra_color_mode`)
    expect(polyhedra_color_row.querySelector(`select`)?.value).toBe(`custom`)
    const polyhedra_swatch =
      polyhedra_color_row.querySelector<HTMLInputElement>(`input[type="color"]`)
    expect(polyhedra_swatch?.value).toBe(`#ff0000`) // a CSS color name shows as drawn
    // the row's label names its select, so the color input and its swatch carry their own name
    expect(polyhedra_color_row.querySelector(`label`)?.htmlFor).toBe(
      query(polyhedra_color_row, `select`).id,
    )
    for (const selector of [`fieldset`, `input[type="color"]`])
      expect(
        polyhedra_color_row.querySelector(selector)?.getAttribute(`aria-label`),
        selector,
      ).toBe(`Polyhedra color`)
    expect(polyhedra_color_row.querySelector(`legend`)).toBeNull()

    for (const [key, expected] of [
      [`bond_thickness`, 0.2],
      [`directional_light`, DEFAULTS.structure.directional_light],
      [`polyhedra_min_neighbors`, DEFAULTS.structure.polyhedra_min_neighbors],
    ] as const) {
      const schema = SETTINGS_CONFIG.structure[key]
      const inputs = [...row_of(key).querySelectorAll<HTMLInputElement>(`input`)]
      expect(inputs.map((input) => input.type).toSorted()).toStrictEqual([`number`, `range`])
      for (const input of inputs) {
        expect(input.valueAsNumber, key).toBe(expected)
        expect(input.min).toBe(`${schema.minimum}`)
        expect(input.max).toBe(`${schema.maximum}`)
      }
    }

    // writes land on the row's own target
    const bond_color = query(row_of(`bond_color_mode`), `input[type="text"]`, HTMLInputElement)
    await type_into(bond_color, `#wrong`)
    expect(bond_color.getAttribute(`aria-invalid`)).toBe(`true`)
    expect(state.scene_props.bond_color).toBeUndefined()
    set_input(bond_color, `#abc`)
    await choose(`polyhedra_neighbor_mode`, `anion`)
    query(row_of(`show_cell_vectors`), `input`).click()
    query(row_of(`show_image_atoms`), `input`).click()
    query(row_of(`keep_molecules_whole`), `input`).click()
    set_input(
      query(row_of(`bond_thickness`), `input[type="number"]`, HTMLInputElement),
      `0.35`,
    )
    await tick()
    expect(state.scene_props.bond_color).toBe(`#aabbcc`)
    expect(state.scene_props.polyhedra_neighbor_mode).toBe(`anion`)
    expect(state.scene_props.bond_thickness).toBe(0.35)
    expect(state.scene_props.show_cell_vectors).toBe(true)
    expect(state.show_image_atoms).toBe(true)
    expect(state.keep_molecules_whole).toBe(true)
    // ...and nothing leaked onto scene_props from the accessor rows
    for (const key of [`show_image_atoms`, `keep_molecules_whole`])
      expect(Object.hasOwn(state.scene_props, key), key).toBe(false)

    // conditional rows follow their gate: the bond swatch only shows for a custom color, the
    // color scale only when coloring by length
    for (const [mode, scale_rows] of [
      [`split`, 0],
      [`length`, 1],
      [`order`, 0],
    ] as const) {
      await choose(`bond_color_mode`, mode)
      expect(state.scene_props.bond_color_mode).toBe(mode)
      expect(row_of(`bond_color_mode`).querySelector(`input[type="color"]`)).toBeNull()
      expect(target.querySelectorAll(`[data-key="bond_color_scale"]`), mode).toHaveLength(
        scale_rows,
      )
    }
    expect(polyhedra_color_row.querySelector(`input[type="color"]`)).not.toBeNull()
    state.scene_props.auto_bond_order = false
    await tick()
    expect(target.querySelector(`[data-key="aromatic_display"]`)).toBeNull()
    state.scene_props.show_bonds = `never`
    state.scene_props.show_polyhedra = `never`
    await tick()
    expect(target.querySelector(`[data-key="bonding_strategy"]`)).toBeNull()
    expect(target.querySelector(`[data-key="polyhedra_opacity"]`)).toBeNull()
  })

  // The full row inventory with every conditional section open, in pane order. A row that
  // silently drops out of the schema tables (or loses its data-key) fails here by name.
  test(`render labelled schema rows with bounds and write each to its own target`, async () => {
    const stream = trail_stream()
    const toggles = $state({
      trajectory_position_stream: { ...stream, elements: [`H`, `O`], n_atoms: 2 },
      show_image_atoms: true,
      image_atom_completion: DEFAULTS.structure.image_atom_completion,
      keep_molecules_whole: false,
      multi_view: false,
    })
    const state = bind_props(
      scene_state({
        ...DEFAULTS.structure,
        show_trajectory_lines: true,
        show_bonds: `always` as const,
        show_polyhedra: `always` as const,
        show_site_labels: true,
        auto_bond_order: true,
        polyhedra_color_mode: `custom` as const,
        vector_color_mode: `uniform` as const,
      }),
      toggles,
    )
    const target = await mount_bound_controls(state, {
      structure: vector_structure,
      vector_series_keys: [`force`],
      displacement_summary: { rmsd: 0.1, max_displacement: 0.2, error: null },
    })
    // oxfmt-ignore
    expect([...target.querySelectorAll<HTMLElement>(`[data-key]`)].map((row) => row.dataset.key)).toStrictEqual([
      // Visibility
      `show_atoms`, `show_image_atoms`, `keep_molecules_whole`, `show_site_labels`, `show_site_indices`, `show_cell_vectors`, `vector_config:force`, `vector_config:magmom`, `show_bonds`, `show_polyhedra`, `image_atom_completion`,
      // Atoms
      `atom_radius`, `same_size_atoms`, `color_scheme`, `atom_color_mode`,
      // Bonds
      `bonding_strategy`, `auto_bond_order`, `aromatic_display`, `bond_color_mode`, `bond_thickness`,
      // Polyhedra
      `polyhedra_neighbor_mode`, `polyhedra_opacity`, `polyhedra_color_mode`, `polyhedra_show_edges`, `polyhedra_hide_center_atoms`, `polyhedra_min_neighbors`, `polyhedra_max_neighbors`, `polyhedra_centers`,
      // Labels
      `site_label_color`, `site_label_size`, `site_label_padding`, `site_label_bg_hex`, `site_label_bg_opacity`, `site_label_offset`,
      // Site vectors
      `vector_scale`, `vector_scale_mode`, `vector_normalize`, `vector_uniform_thickness`, `vector_color_mode`, `vector_color`, `vector_origin_gap`, `vector_scale:force`, `vector_scale:magmom`,
      // Cell
      `cell_type`, `supercell_scaling`, `cell_edge_color`, `cell_edge_opacity`, `cell_surface_color`, `cell_surface_opacity`,
      // Camera
      `camera_projection`, `auto_rotate`, `zoom_to_cursor`, `multi_view`, `rotation`, `zone_axis`,
      `rotate_speed`, `zoom_speed`, `pan_speed`, `rotation_damping`,
      // Scene
      `background_color`, `background_opacity`, `directional_light`, `ambient_light`, `depth_cue`, `ambient_occlusion`,
      // Overlays
      `show_displacement_arrows`, `displacement_arrow_scale`, `displacement_arrow_color`,
      `show_trajectory_lines`, `trajectory_line_elements`, `trajectory_line_trail_frames`, `trajectory_line_frame_stride`, `trajectory_line_color_mode`, `trajectory_line_wrap_mode`,
    ])

    expect_labelled_settings_grid(target)
    // a plain row and a paired one
    for (const key of [`show_site_labels`, `bond_color_mode`] as const) {
      const label = query(target, `[data-key="${key}"]`).firstElementChild
      if (!label) throw new Error(`${key} label is missing`)
      label.dispatchEvent(new PointerEvent(`pointerover`, { bubbles: true }))
      await vi.waitFor(() => {
        const tooltip = document.querySelector(
          `[id="${label.getAttribute(`aria-describedby`)}"]`,
        )
        expect(tooltip?.textContent).toBe(SETTINGS_CONFIG.structure[key].description)
      })
      label.dispatchEvent(new PointerEvent(`pointerout`, { bubbles: true }))
    }

    const sliders = [
      [`Radius scale`, `atom_radius`, undefined, 0.05],
      [`Auto-rotate speed`, `auto_rotate`, undefined, 0.01],
      [`Trail length`, `trajectory_line_trail_frames`, stream.n_frames, undefined],
      [`Frame stride`, `trajectory_line_frame_stride`, undefined, undefined],
    ] as const
    for (const [label_text, setting, max, step] of sliders) {
      const config = SETTINGS_CONFIG.structure[setting]
      const label = find_label(target, label_text)
      if (!label) throw new Error(`${label_text} slider is missing`)
      const inputs = [...label.querySelectorAll<HTMLInputElement>(`input`)]
      expect(inputs).toHaveLength(2)
      for (const input of inputs) {
        expect(input.min).toBe(`${config.minimum}`)
        expect(input.max).toBe(`${max ?? config.maximum}`)
        const expected_step = step ?? config.multipleOf
        if (expected_step !== undefined) expect(input.step).toBe(`${expected_step}`)
      }
      expect(inputs[1].getAttribute(`aria-label`)).toBe(label_text)
    }

    // Every schema-backed slider writes a number (never the input's string) to the object
    // that owns the key, and every schema-backed checkbox flips its own target.
    const owner_of = (key: string): Record<string, unknown> =>
      key in state && key !== `scene_props` ? state : state.scene_props
    const schema_rows = [...target.querySelectorAll<HTMLElement>(`label[data-key]`)].filter(
      (row) => (row.dataset.key ?? ``) in SETTINGS_CONFIG.structure,
    )
    expect(schema_rows.length).toBeGreaterThan(40)
    for (const row of schema_rows) {
      const key = row.dataset.key ?? ``
      const number = row.querySelector<HTMLInputElement>(`input[type="number"]`)
      const checkbox = row.querySelector<HTMLInputElement>(`input[type="checkbox"]`)
      if (number) {
        const written = (Number(number.min) + Number(number.max)) / 2
        await type_into(number, `${written}`)
        expect(owner_of(key)[key], key).toBe(written)
      } else if (checkbox && !key.startsWith(`show_`)) {
        // (show_* toggles unmount the sections the later rows live in)
        const before = owner_of(key)[key]
        await fire(checkbox)
        expect(owner_of(key)[key], key).toBe(!before)
      }
    }
    // the cell rows are plain scene_props rows
    expect(state.scene_props.cell_edge_opacity).toBe(0.5)
    // the completion picker writes its own top-level bindable, like the image-atom toggle
    await choose(`image_atom_completion`, `none`)
    expect(state.image_atom_completion).toBe(`none`)
    const scale_select = query(
      target,
      `[data-key="vector_scale_mode"] select`,
      HTMLSelectElement,
    )
    expect(scale_select.value).toBe(`auto`)
    expect([...scale_select.options].map((option) => option.value)).toStrictEqual([
      `auto`,
      `frame`,
    ])
    await choose(`vector_scale_mode`, `frame`)
    expect(state.scene_props.vector_scale_mode).toBe(`frame`)
  })

  // the thermal-ellipsoid rows only show for a structure with ADPs (CIF _atom_site_aniso_*),
  // the probability slider only while ellipsoids are on
  test(`offers thermal ellipsoid rows only for structures with ADPs`, async () => {
    const row_keys = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLElement>(`[data-key]`)].map((row) => row.dataset.key)
    const plain = await mount_bound_controls(scene_state({ ...DEFAULTS.structure }))
    expect(row_keys(plain)).not.toContain(`show_thermal_ellipsoids`)
    const adp_U_cart = [0.01, 0.02, 0.03].map((diag, idx) => [0, 0, 0].with(idx, diag))
    const state = scene_state({ ...DEFAULTS.structure })
    const target = await mount_bound_controls(state, {
      structure: with_site_props({ adp_U_cart }),
    })
    expect(row_keys(target)).toContain(`show_thermal_ellipsoids`)
    expect(row_keys(target)).not.toContain(`ellipsoid_probability`)
    await fire(query(target, `[data-key="show_thermal_ellipsoids"] input[type="checkbox"]`))
    expect(state.scene_props.show_thermal_ellipsoids).toBe(true)
    expect(row_keys(target)).toContain(`ellipsoid_probability`)
    state.scene_props.site_tensor = { key: `efg`, scale: 1 }
    await tick()
    expect(row_keys(target)).not.toContain(`show_thermal_ellipsoids`)
    expect(row_keys(target)).not.toContain(`ellipsoid_probability`)
    state.scene_props.site_tensor = undefined
    await tick()
    expect(row_keys(target)).toContain(`ellipsoid_probability`)
  })

  test(`names tensor controls that fail to load`, async () => {
    const modules = [`TensorColors`, `TensorOptions`].map(
      (name) => `#lib/structure/${name}.svelte`,
    )
    for (const module of modules) vi.doMock(module, () => Promise.reject(new Error(`offline`)))
    onTestFinished(() => modules.forEach((module) => void vi.doUnmock(module)))
    const structure = with_site_props({ efg: IDENTITY_MATRIX3 })
    const target = await mount_bound_controls(scene_state({}), { structure })
    await choose(`site_tensor`, `efg`)
    await vi.waitFor(() =>
      expect(
        Array.from(target.querySelectorAll(`[role=alert]`), (node) => node.textContent),
      ).toStrictEqual([
        expect.stringMatching(/^Tensor colors failed to load: /),
        expect.stringMatching(/^Tensor options failed to load: /),
      ]),
    )
  })

  test(`discovers tensors, shares display options and remembers scales per property`, async () => {
    const structure = with_site_props({
      adp_U_cart: IDENTITY_MATRIX3,
      shielding: IDENTITY_MATRIX3,
      mixed: IDENTITY_MATRIX3,
    })
    structure.sites[0].properties = { efg: IDENTITY_MATRIX3, mixed: [1, 2, 3] }
    structure.sites.push(
      make_site(`K`, [0, 0, 0], [0, 0, 0], `K`, { partial: IDENTITY_MATRIX3 }, 0.5),
    )
    const state = scene_state({})
    const target = await mount_bound_controls(state, { structure })
    const picker = query<HTMLSelectElement>(target, `[data-key="site_tensor"] select`)
    expect([...picker.options].map(({ value }) => value)).toStrictEqual([
      ``,
      `efg`,
      `shielding`,
    ])
    await choose(`site_tensor`, `efg`)
    await settle_imports()
    const color_input = (name: string) =>
      query<HTMLInputElement>(target, `[data-key="tensor_color"] [aria-label="${name}"]`)
    const opacity = query<HTMLInputElement>(
      target,
      `[data-key="tensor_opacity"] input[type="range"]`,
    )
    expect(opacity.value).toBe(`0.2`)
    expect(target.querySelector(`[aria-label="O tensor color"]`)).toBeNull()
    set_input(color_input(`Tensor color`), `#007788`)
    await type_into(opacity, `0.45`)
    expect(color_input(`H tensor color`).value).toBe(`#007788`)
    await type_into(color_input(`H tensor color`), `#663399`)
    const scale = query<HTMLInputElement>(target, `[data-key="tensor_scale"] input`)
    await commit_value(scale, `0.25`)
    await commit_value(scale, `-1`)
    expect(scale.value).toBe(`0.25`)
    await fire(query(target, `[data-key="tensor_axes"] input`))
    await fire(query(target, `[data-key="tensor_anisotropy"] input`))
    const unset_keys = [
      `scale`,
      `normalize_sites`,
      `element_scales`,
      `hidden_elements`,
      `convention`,
      `unit`,
      `efg_unit`,
      `isotopes`,
      `quadrupole_moments`,
    ]
    const display = {
      ...Object.fromEntries(unset_keys.map((key) => [key, undefined])),
      label: undefined,
      show_axes: true,
      anisotropy_only: true,
      color: `#007788`,
      element_colors: { H: `#663399` },
      opacity: 0.45,
    }
    expect(state.scene_props.site_tensor).toStrictEqual({
      key: `efg`,
      ...display,
      scale: 0.25,
    })
    await choose(`site_tensor`, `shielding`)
    expect(state.scene_props.site_tensor).toStrictEqual({ key: `shielding`, ...display })
    expect(color_input(`O tensor color`).value).toBe(`#007788`)
    expect(color_input(`H tensor color`).value).toBe(`#663399`)
    await type_into(color_input(`Tensor color`), `#abcdef`)
    expect(state.scene_props.site_tensor?.element_colors).toBeUndefined()
    expect(color_input(`H tensor color`).value).toBe(`#abcdef`)
    expect(scale.value).toBe(``)
    await commit_value(scale, `1`)
    await commit_value(scale, ``)
    expect(state.scene_props.site_tensor?.scale).toBeUndefined()
    const multiplier = color_input(`H tensor scale multiplier`)
    const visibility = color_input(`Show H tensors`)
    for (const value of [`2.5`, `0`, ``]) {
      await commit_value(multiplier, value)
      expect(multiplier.value).toBe(`2.5`)
    }
    await fire(visibility)
    expect(multiplier.disabled).toBe(true)
    expect(color_input(`H tensor color`).disabled).toBe(true)
    expect(state.scene_props.site_tensor).toMatchObject({
      element_scales: { H: 2.5 },
      hidden_elements: [`H`],
    })
    await choose(`site_tensor`, `efg`)
    expect(visibility.checked).toBe(true)
    expect(multiplier.disabled).toBe(false)
    expect(scale.value).toBe(`0.25`)
    expect(multiplier.value).toBe(`1`)
    const efg_settings = {
      convention: `decreasing`,
      unit: `au`,
      efg_unit: `V/Å²`,
      isotopes: { H: 2 },
      quadrupole_moments: { H: { 2: 2.86 } },
    } as const
    Object.assign(state.scene_props.site_tensor ?? {}, efg_settings)
    await tick()
    expect(query<HTMLSelectElement>(target, `[aria-label="H isotope"]`).value).toBe(`2`)
    await choose(`site_tensor`, `shielding`)
    expect(state.scene_props.site_tensor?.convention).toBeUndefined()
    expect(state.scene_props.site_tensor?.unit).toBeUndefined()
    expect(state.scene_props.site_tensor?.isotopes).toBeUndefined()
    expect(state.scene_props.site_tensor?.quadrupole_moments).toBeUndefined()
    expect(target.querySelector(`[aria-label="H isotope"]`)).toBeNull()
    expect(scale.value).toBe(``)
    expect(multiplier.value).toBe(`2.5`)
    expect(visibility.checked).toBe(false)
    await fire(visibility)
    expect(state.scene_props.site_tensor?.hidden_elements).toStrictEqual([])
    expect(multiplier.disabled).toBe(false)
    expect(multiplier.value).toBe(`2.5`)
    await choose(`site_tensor`, `efg`)
    expect(state.scene_props.site_tensor).toMatchObject(efg_settings)
    await reset_row(`site_tensor`)
    expect(state.scene_props.site_tensor).toBeUndefined()
    expect(target.contains(scale)).toBe(false)
    await choose(`site_tensor`, `efg`)
    expect(state.scene_props.site_tensor?.scale).toBeUndefined()
  })

  test.each([undefined, `unknown`])(
    `an EFG source override enables coupling and resets to file unit %s`,
    async (unit) => {
      const structure = with_site_props({ efg: IDENTITY_MATRIX3 })
      if (unit) structure.properties = { tensor_units: { efg: unit } }
      const state = scene_state({
        site_tensor: { key: `efg`, isotopes: { H: 3 }, label: `coupling` },
      })
      const target = await mount_bound_controls(state, { structure })
      const input = query<HTMLSelectElement>(target, `[aria-label="EFG input"]`)
      const isotope = `[aria-label="H isotope"]`
      const label = query<HTMLSelectElement>(target, `select:has(option[value="coupling"])`)
      expect(target.querySelector(isotope)).toBeNull()
      set_select(input, `V/m²`)
      expect(state.scene_props.site_tensor?.unit).toBe(`V/m²`)
      const hydrogen = query<HTMLSelectElement>(target, isotope)
      expect(hydrogen.selectedOptions[0].textContent).toBe(`3H unavailable`)
      expect(label.selectedOptions[0].disabled).toBe(true)
      set_select(hydrogen, `2`)
      expect(label.selectedOptions[0].disabled).toBe(false)
      const visibility = query<HTMLInputElement>(target, `[aria-label="Show H tensors"]`)
      for (const hidden of [true, false]) {
        await fire(visibility)
        expect(hydrogen.disabled).toBe(hidden)
        expect(hydrogen.value).toBe(`2`)
        expect(label.selectedOptions[0].disabled).toBe(hidden)
      }
      set_select(input, ``)
      expect(target.querySelector(isotope)).toBeNull()
      expect(label.value).toBe(`coupling`)
      expect(label.selectedOptions[0].disabled).toBe(true)
      expect(state.scene_props.site_tensor?.unit).toBeUndefined()
      expect(input.selectedOptions[0].textContent).toBe(
        unit ? `File (${unit})` : `Unspecified`,
      )
    },
  )

  test.each([
    [`H`, 2, 2.86], // override a preset
    [`K`, 39, 58], // add an element without presets
  ] as const)(
    `keeps a custom %s moment when coupling is toggled`,
    async (element, mass, moment) => {
      const properties = { efg: IDENTITY_MATRIX3 }
      const structure = make_crystal(4, [{ element, abc: [0, 0, 0], properties }])
      const state = scene_state({
        site_tensor: {
          key: `efg`,
          unit: `au`,
          isotopes: { [element]: mass },
          quadrupole_moments: { [element]: { [mass]: moment } },
        },
      })
      const target = await mount_bound_controls(state, { structure })
      const isotope = () =>
        query<HTMLSelectElement>(target, `[aria-label="${element} isotope"]`)
      for (const value of [``, String(mass)]) {
        set_select(isotope(), value)
        expect(isotope().value).toBe(value)
      }
      expect(isotope().selectedOptions[0].title).toBe(`Q = ${moment} mb`)
    },
  )

  test(`per-axis inputs replace one component and leave the others`, async () => {
    const state = scene_state({
      ...DEFAULTS.structure,
      show_site_labels: true,
      site_label_offset: [0.1, 0.2, 0.3] as Vec3,
      rotation: [0, Math.PI, 0] as Vec3,
    })
    const target = await mount_bound_controls(state)
    const offset_inputs = target.querySelectorAll<HTMLInputElement>(
      `[data-key="site_label_offset"] input`,
    )
    expect(offset_inputs).toHaveLength(3)
    set_input(offset_inputs[2], `-0.5`)
    const rotation_inputs = target.querySelectorAll<HTMLInputElement>(
      `[data-key="rotation"] input[type="number"]`,
    )
    expect([...rotation_inputs].map((input) => input.valueAsNumber)).toStrictEqual([0, 180, 0])
    set_input(rotation_inputs[0], `450`) // clamped to 360, i.e. wraps to 0
    await type_into(rotation_inputs[2], `90`)
    expect(state.scene_props.site_label_offset).toStrictEqual([0.1, 0.2, -0.5])
    expect(state.scene_props.rotation).toStrictEqual([0, Math.PI, Math.PI / 2])
  })

  // The pair_cutoffs strategy's rows edit only its own options, and every edit leaves a valid
  // cutoff table (the scene's validation would throw on any other)
  test(`pair cutoff rows add, edit, rename and remove element pairs`, async () => {
    const state = scene_state({
      ...DEFAULTS.structure,
      bonding_options: { electroneg_ratio: { strength_threshold: 0.5 } },
    })
    const target = await mount_bound_controls(state) // simple_structure: H2O
    expect(target.querySelector(`.pair-cutoffs`)).toBeNull()
    await choose(`bonding_strategy`, `pair_cutoffs`)
    const add = query(target, `.pair-cutoffs > button`, HTMLButtonElement)
    const cutoffs = () => ({
      ...state.scene_props.bonding_options?.pair_cutoffs?.pair_cutoffs,
    })
    const change = (selector: string, value: string) =>
      commit_value(query<HTMLInputElement | HTMLSelectElement>(target, selector), value)
    const bound = (pair: string, end: `min` | `max`) =>
      `input[aria-label="${pair} ${end} (Å)"]`
    const second_of = (pair: string) => `select[aria-label="Second element of ${pair}"]`

    // unset cutoffs show the defaults the scene bonds with, unlike pairs first, as rows that
    // are stored only once one is edited
    const shown = () =>
      [...target.querySelectorAll(`.pair-cutoffs input[aria-label$="max (Å)"]`)].map(
        (input) => input.getAttribute(`aria-label`)?.split(` `)[0],
      )
    expect(shown()).toStrictEqual([`H-O`, `H-H`, `O-O`])
    expect(cutoffs()).toStrictEqual({})
    expect(add.disabled).toBe(true)
    // removing a row stores the others, and adding the pair back restores its default range
    await fire(query(target, `button[aria-label="Remove H-H"]`))
    expect(Object.keys(cutoffs())).toStrictEqual([`H-O`, `O-O`])
    await fire(add)
    expect(cutoffs()).toStrictEqual({ 'H-O': [0, 1.12], 'O-O': [0, 1.52], 'H-H': [0, 0.71] })
    expect(add.disabled).toBe(true)
    for (const [min, max] of Object.values<readonly [number, number]>(cutoffs()))
      expect([min, max > 0]).toStrictEqual([0, true])
    // the other strategy's options are left alone
    expect(state.scene_props.bonding_options?.electroneg_ratio).toStrictEqual({
      strength_threshold: 0.5,
    })

    // a bound moved past the other one drags it along
    await change(bound(`H-O`, `min`), `1.5`)
    await change(bound(`H-O`, `max`), `1.2`)
    expect(cutoffs()[`H-O`]).toStrictEqual([1.2, 1.2])
    await change(bound(`H-O`, `min`), `-1`)
    expect(cutoffs()[`H-O`]).toStrictEqual([0, 1.2])

    // renaming onto a pair another row names is refused, onto a free one keeps the range
    await change(second_of(`H-H`), `O`)
    expect(Object.keys(cutoffs())).toStrictEqual([`H-O`, `O-O`, `H-H`])
    await fire(query(target, `button[aria-label="Remove H-O"]`))
    expect(Object.keys(cutoffs())).toStrictEqual([`O-O`, `H-H`])
    expect(add.disabled).toBe(false)
    const { 'H-H': h_h_range, 'O-O': o_o_range } = cutoffs()
    await change(second_of(`H-H`), `O`)
    expect(cutoffs()).toStrictEqual({ 'O-O': o_o_range, 'H-O': h_h_range })
    expect(target.querySelector(`.pair-cutoffs [role="alert"]`)).toBeNull()
  })

  // Rotation number inputs clamp to [0, 360] then wrap 360 -> 0; the paired slider shows it
  test.each([
    [`999`, 0], // above max clamps to 360, which wraps to 0
    [`-90`, 0], // below min clamps to 0
    [`360`, 0], // the wrap boundary itself
    [`359`, 359],
    [`180`, 180],
  ])(`rotation input %s lands on %i degrees`, async (typed, degrees) => {
    const state = $state({ scene_props: { ...DEFAULTS.structure } })
    const target = await mount_bound_controls(state)
    const [number_input, range_input] = [`number`, `range`].map((type) =>
      query(target, `[data-key="rotation"] input[type="${type}"]`, HTMLInputElement),
    )
    await type_into(number_input, typed)
    expect(range_input.valueAsNumber).toBe(degrees)
    expect(state.scene_props.rotation[0]).toBeCloseTo((degrees * Math.PI) / 180, 12)
  })
})

describe(`StructureControls layout`, () => {
  test(`topic groups, settings search and the mount-time reset baseline`, async () => {
    const state = $state({ controls_open: false, scene_props: { atom_radius: 1.2 } })
    const target = await mount_bound_controls(state)
    // edited before the pane first opens: the reset baseline stays the mount snapshot
    state.scene_props.atom_radius = 1.6
    await tick()
    state.controls_open = true
    await tick()
    const groups = [...target.querySelectorAll<HTMLDetailsElement>(`details.settings-group`)]
    expect(
      groups.map((group) => [group.querySelector(`.group-title`)?.textContent, group.open]),
    ).toStrictEqual([
      [`Appearance`, true],
      [`Camera`, false],
      [`Scene`, false],
      [`Preferences`, false],
    ])
    expect(groups[0]?.matches(`:first-of-type`)).toBe(true)
    expect(groups[3]?.matches(`:first-of-type`)).toBe(false)
    // descriptions are search text (data-description), hover tooltips and aria-description
    expect(target.querySelector(`[data-description]`)).not.toBeNull()
    expect(
      target.querySelector(`[data-key="color_scheme"]`)?.getAttribute(`aria-description`),
    ).toMatch(/\w/u)

    await fire(doc_query(`.open-search`))
    const search = doc_query<HTMLInputElement>(`input[type="search"]`)
    await type_into(search, `damp`)
    expect(groups[0]?.hasAttribute(`data-search-hidden`)).toBe(true)
    expect(groups[1]?.hasAttribute(`data-search-hidden`)).toBe(false)
    expect(groups[1]?.open).toBe(true)
    expect(groups[2]?.hasAttribute(`data-search-hidden`)).toBe(true)
    expect(groups[3]?.hasAttribute(`data-search-hidden`)).toBe(true)
    expect(
      target
        .querySelector<HTMLElement>(`[data-key="rotation_damping"]`)
        ?.hasAttribute(`data-search-hidden`),
    ).toBe(false)
    state.controls_open = false
    await tick()
    state.scene_props.atom_radius = 1.8
    state.controls_open = true
    await tick()
    expect(target.querySelector<HTMLInputElement>(`input[type="search"]`)?.value).toBe(`damp`)
    expect(
      target.querySelector<HTMLInputElement>(`[data-key="atom_radius"] input[type="number"]`)
        ?.valueAsNumber,
    ).toBe(1.8)
    await reset_row(`atom_radius`)
    expect(state.scene_props.atom_radius).toBe(1.2)
  })
})

const property_structure = with_site_props({
  charge: 0.5,
  velocity: 2,
  [CNA_TYPE_PROPERTY]: 1,
})
const persisted_controls = (atom_color_config: AtomColorConfig) => ({
  scene_props: {
    atom_radius: 1.35,
    ambient_light: 2.5,
    cell_edge_opacity: 0.75,
    show_trajectory_lines: true,
  },
  atom_color_config,
  color_scheme: `Jmol` as const,
  background_color: `#123456`,
  background_opacity: 0.4,
  show_image_atoms: false,
  supercell_scaling: `2x2x1`,
  multi_view: true,
})
const mount_persisted_controls = async (
  atom_color_config: AtomColorConfig = DEFAULT_ATOM_COLOR_CONFIG,
) => {
  save_structure_view_state(create_structure_view_state(persisted_controls(atom_color_config)))
  const toggles = $state({
    atom_color_config: DEFAULT_ATOM_COLOR_CONFIG,
    color_scheme: DEFAULTS.color_scheme,
    background_color: undefined,
    background_opacity: DEFAULTS.background_opacity,
    show_image_atoms: DEFAULTS.structure.show_image_atoms,
    supercell_scaling: `1x1x1`,
    multi_view: false,
  })
  const initial_scene = { ...DEFAULTS.structure }
  const state = bind_props(scene_state(initial_scene), toggles)
  const target = await mount_bound_controls(state, {
    persist_settings: true,
    structure: property_structure,
  })
  return { target, state, initial_scene }
}

describe(`StructureControls reactive props`, () => {
  // oxfmt-ignore
  test.each<AtomColorConfig>([
    DEFAULT_ATOM_COLOR_CONFIG,
    { mode: `coordination`, color_scale: `interpolateTurbo`, scale_type: `categorical` },
    { mode: `property`, property_key: `velocity`, color_scale: `interpolateTurbo`, scale_type: `categorical` },
  ])(
    `restores $mode coloring and treats persisted settings as the reset snapshot`,
    async (atom_color_config) => {
      const { state, target, initial_scene } =
        await mount_persisted_controls(atom_color_config)
      expect(state.scene_props).not.toBe(initial_scene)
      expect(initial_scene).toStrictEqual(DEFAULTS.structure)
      expect(state).toMatchObject(persisted_controls(atom_color_config))
      // Persisted values define this session's reset snapshot, so they do not immediately
      // masquerade as unsaved changes.
      expect(
        target.querySelector(`button[aria-label="Restore atoms to initial values"]`),
      ).toBeNull()
      await choose(
        `atom_color_mode`,
        atom_color_config.mode === `element` ? `coordination` : `element`,
      )
      await reset_row(`atom_color_mode`)
      expect(state.atom_color_config).toStrictEqual(atom_color_config)
      for (const reset_button of [
        `[data-key="atom_color_property_key"] .setting-reset-button`,
        `button[aria-label="Restore atoms to initial values"]`,
      ]) {
        await choose(`atom_color_mode`, `property`)
        await choose(`atom_color_property_key`, CNA_TYPE_PROPERTY)
        await fire(doc_query(reset_button))
        expect(state.atom_color_config).toStrictEqual(atom_color_config)
      }
    },
  )

  // Press and release the controls pane's right resize handle
  const start_pane_resize = () => {
    const init = { bubbles: true, button: 0, isPrimary: true, pointerId: 1 }
    doc_query(`[data-resize-edge=right]`).dispatchEvent(new PointerEvent(`pointerdown`, init))
  }
  const end_pane_resize = () =>
    document.dispatchEvent(new PointerEvent(`pointerup`, { pointerId: 1 }))

  test(`persists changed settings and pane size after debounce`, async () => {
    const { state } = await mount_persisted_controls()
    state.scene_props = { ...state.scene_props, atom_radius: 1.6 }
    const pane = doc_query(`.controls-pane`)
    // A real resize takes ownership from the pane's automatic anchoring.
    start_pane_resize()
    flushSync()
    pane.style.width = `520px`
    pane.style.setProperty(`--pane-resized-height`, `610px`)
    // The size the drag wrote flows back through state without a second style write: each
    // one on this ancestor makes the color bars inside re-resolve their theme colors
    const style_writes = new MutationObserver(() => {})
    style_writes.observe(pane, { attributeFilter: [`style`] })
    trigger_resize_observer(pane)
    flushSync()
    expect(style_writes.takeRecords()).toStrictEqual([])
    style_writes.disconnect()
    end_pane_resize()
    await vi.waitFor(() =>
      expect(load_structure_view_state()).toMatchObject({
        settings: { structure: { atom_radius: 1.6 } },
        viewer: { controls_pane_size: { width: 520, height: 610 } },
      }),
    )
  })

  // Once a resize owns the pane's size, an imported size reaches the pane and importing a state
  // without one hands the pane back its automatic size. (Before any drag or resize, the pane's
  // anchoring clears inline sizes whenever it re-anchors, so a size restored on mount does not
  // survive opening the pane: a svelte-widgets DraggablePane limitation.)
  test(`applies imported pane sizes and clears them on a sizeless import`, async () => {
    const { target } = await mount_persisted_controls()
    const pane = doc_query(`.controls-pane`)
    start_pane_resize()
    end_pane_resize()
    flushSync()
    const pane_size = () => [
      pane.style.width,
      pane.style.getPropertyValue(`--pane-resized-height`),
    ]
    for (const [controls_pane_size, expected] of [
      [{ width: 600, height: 700 }, [`600px`, `700px`]],
      [{ width: 640 }, [`640px`, ``]],
      [undefined, [``, ``]],
    ] as const) {
      const shared = create_structure_view_state({ scene_props: {}, controls_pane_size })
      await import_settings_file(
        target,
        serialize_structure_view_state(shared),
        /Imported shared-view\.json/,
      )
      flushSync()
      expect(pane_size()).toStrictEqual(expected)
    }
  })

  // Nothing else may change alongside it: comparing against the mount baseline rather than the
  // last save would leave 1.6 on disk, and a second moving part would mask that by making the
  // serialized state differ from the baseline anyway.
  test(`re-saves a setting driven away from and back to its restored value`, async () => {
    const { state } = await mount_persisted_controls()
    state.scene_props = { ...state.scene_props, atom_radius: 1.6 }
    await vi.waitFor(() =>
      expect(load_structure_view_state()?.settings.structure.atom_radius).toBe(1.6),
    )

    state.scene_props = { ...state.scene_props, atom_radius: 1.35 }
    await vi.waitFor(() =>
      expect(load_structure_view_state()?.settings.structure.atom_radius).toBe(1.35),
    )
  })

  test(`reset-all restores defaults and clears persisted state`, async () => {
    const { state } = await mount_persisted_controls()
    state.scene_props = {
      ...state.scene_props,
      vector_configs: { force: { visible: false, color: `#ff0000`, scale: 4 } },
    }
    const before_reset = state.scene_props
    await fire(doc_query(`button.reset-all-settings`))
    // reset edits the caller's settings object in place rather than swapping in a copy
    expect(state.scene_props).toBe(before_reset)
    const { atom_radius, ambient_light, show_trajectory_lines } = DEFAULTS.structure
    expect(state).toMatchObject({
      scene_props: { atom_radius, ambient_light, show_trajectory_lines },
      color_scheme: DEFAULTS.color_scheme,
      background_color: undefined,
      supercell_scaling: `1x1x1`,
    })
    expect(state.scene_props.vector_configs).toStrictEqual({})
    expect(localStorage.getItem(STRUCTURE_VIEW_STATE_STORAGE_KEY)).toBeNull()
  })

  test(`persistence is opt-in and disabled by default`, async () => {
    save_structure_view_state(
      create_structure_view_state({ scene_props: { atom_radius: 1.5 } }),
    )
    const state = $state({ scene_props: { ...DEFAULTS.structure } })
    await mount_bound_controls(state)

    expect(state.scene_props.atom_radius).toBe(DEFAULTS.structure.atom_radius)
    // Saves are debounced, so asserting after a single tick would hold even with persistence
    // switched on. Drive the clock past the timer to prove nothing was ever queued.
    vi.useFakeTimers()
    try {
      state.scene_props.atom_radius = 2
      await tick()
      await vi.advanceTimersByTimeAsync(1000)
    } finally {
      vi.useRealTimers()
    }
    expect(load_structure_view_state()?.settings.structure.atom_radius).toBe(1.5)
  })

  test(`copies and imports viewer settings through the visible actions`, async () => {
    const initial_scene = { ...DEFAULTS.structure }
    const toggles = $state({ atom_color_config: DEFAULT_ATOM_COLOR_CONFIG })
    const state = bind_props(scene_state(initial_scene), toggles)
    const target = await mount_bound_controls(state, { persist_settings: false })
    vi.mocked(navigator.clipboard.writeText).mockClear()
    doc_query<HTMLButtonElement>(`button[aria-label="Copy viewer settings JSON"]`).click()
    const copied = vi.mocked(navigator.clipboard.writeText).mock.lastCall?.[0]
    expect(JSON.parse(copied ?? `{}`)).toMatchObject({
      version: 1,
      settings: { structure: { atom_radius: DEFAULTS.structure.atom_radius } },
    })

    const atom_color_config = {
      mode: `wyckoff`,
      color_scale: `interpolateTurbo`,
      scale_type: `continuous`,
    } as const
    const shared = create_structure_view_state({
      scene_props: { atom_radius: 1.8, camera_projection: `perspective` },
      atom_color_config,
    })
    await import_settings_file(
      target,
      serialize_structure_view_state(shared),
      /Imported shared-view\.json/,
    )
    expect(state.scene_props).toMatchObject({
      atom_radius: 1.8,
      camera_projection: `perspective`,
    })
    expect(state.atom_color_config).toStrictEqual(atom_color_config)
    expect(state.scene_props).not.toBe(initial_scene)
    expect(initial_scene).toStrictEqual(DEFAULTS.structure)
  })

  // oxfmt-ignore
  test.each([
    [`malformed JSON`, `{"nope":`, /Invalid JSON/],
    [`unsupported version`, JSON.stringify({ version: 999 }), /Unsupported view-state version 999; expected 1/],
  ])(`import rejects %s and leaves settings untouched`, async (_label, payload, status) => {
    const state = $state({ scene_props: { ...DEFAULTS.structure, atom_radius: 1.4 } })
    const target = await mount_bound_controls(state, { persist_settings: false })
    await import_settings_file(target, payload, status)
    expect(target.querySelector(`small.settings-import-status[role="alert"]`)).not.toBeNull()
    expect(state.scene_props.atom_radius).toBe(1.4)
  })

  test(`atom color mode row reset restores its derived scale type`, async () => {
    const state = color_config_state(
      next_atom_color_config(
        {
          mode: `element`,
          color_scale: DEFAULTS.structure.atom_color_scale,
          scale_type: DEFAULTS.structure.atom_color_scale_type,
        },
        DEFAULTS.structure.atom_color_mode,
        [],
      ),
    )
    const structure = with_site_props({ selective_dynamics: [true, true, true] })
    const target = await mount_bound_controls(state, { structure })
    await choose(`atom_color_mode`, `selective_dynamics`)
    expect(state.atom_color_config.scale_type).toBe(`categorical`)

    doc_query<HTMLInputElement>(`input[aria-label="Color scale"]`).dispatchEvent(
      new MouseEvent(`mouseup`, { bubbles: true }),
    )
    await tick()
    const turbo = [...document.querySelectorAll<HTMLElement>(`[role="option"]`)].find(
      (option) => option.textContent?.includes(`Turbo`),
    )
    if (!turbo) throw new Error(`Turbo color scale option not found`)
    await fire(turbo)
    expect(state.atom_color_config.color_scale).toBe(`interpolateTurbo`)
    await reset_row(`atom_color_scale`)
    expect(state.atom_color_config.color_scale).toBe(DEFAULTS.structure.atom_color_scale)
    await reset_row(`atom_color_mode`)
    expect(state.atom_color_config).toMatchObject({
      mode: DEFAULTS.structure.atom_color_mode,
      scale_type: DEFAULTS.structure.atom_color_scale_type,
    })
    expect(
      target.querySelector(`[data-key="atom_color_mode"] .setting-reset-button`),
    ).toBeNull()
  })

  // A viewer started in custom coloring: the mode reset must hand back its color_fn and names,
  // since a plain switch to `custom` has none and throws. While active, the select shows its
  // label (else "Custom") instead of going blank; once left, custom is no longer an option.
  test.each([
    [
      `Local order (solid / liquid)`,
      { 0: `Liquid`, 1: `Solid` },
      `Local order (solid / liquid)`,
    ],
    [undefined, undefined, `Custom`],
  ])(
    `atom color mode reset restores a custom coloring labeled %s`,
    async (label, value_labels, shown) => {
      const color_fn = (_site: unknown, idx: number) => idx
      const state = color_config_state({
        ...DEFAULT_ATOM_COLOR_CONFIG,
        mode: `custom`,
        color_fn,
        scale_type: `categorical`,
        ...(label && { label }),
        ...(value_labels && { value_labels }),
      })
      await mount_bound_controls(state)
      const select = () => doc_query<HTMLSelectElement>(`[data-key="atom_color_mode"] select`)
      const custom_option = () => select().querySelector(`option[value="custom"]`)
      expect(select().value).toBe(`custom`)
      expect(custom_option()?.textContent).toBe(shown)
      await choose(`atom_color_mode`, `element`)
      expect(state.atom_color_config.mode).toBe(`element`)
      expect(custom_option()).toBeNull()
      await reset_row(`atom_color_mode`)
      expect(state.atom_color_config).toStrictEqual({
        ...DEFAULT_ATOM_COLOR_CONFIG,
        mode: `custom`,
        color_fn,
        scale_type: `categorical`,
        label,
        value_labels,
      })
      expect(custom_option()?.textContent).toBe(shown)
    },
  )

  // A host's property label names one key, so a key or mode switch drops it and only the row
  // reset can bring it back
  test.each([
    [`atom_color_property_key`, `charge`],
    [`atom_color_mode`, `element`],
  ])(`%s reset restores a property coloring's host label`, async (key, other) => {
    const labeled: AtomColorConfig = {
      mode: `property`,
      property_key: `velocity`,
      label: `Speed (Å/fs)`,
      color_scale: DEFAULTS.structure.atom_color_scale,
      scale_type: `continuous`,
    }
    const state = color_config_state(labeled)
    await mount_bound_controls(state, { structure: property_structure })
    await choose(key, other)
    expect(state.atom_color_config).not.toHaveProperty(`label`)
    await reset_row(key)
    expect(state.atom_color_config).toStrictEqual(labeled)
  })

  // The label colors are CSS strings the scene owns, read through derived bindings rather than
  // mirrored into local state. Only the hex behind a fully transparent background has nowhere
  // in that string to live, so that one value is remembered here.
  test(`site label colors round-trip through scene props`, async () => {
    const bg_color = `color-mix(in srgb, #000000 20%, transparent)`
    const state = scene_state({
      show_site_labels: true,
      site_label_color: `#111111`,
      site_label_bg_color: bg_color,
    })

    const target = await mount_bound_controls(state)
    // mounting the pane reads those strings, it does not rewrite them
    expect(state.scene_props.site_label_color).toBe(`#111111`)
    expect(state.scene_props.site_label_bg_color).toBe(bg_color)

    state.scene_props = {
      ...state.scene_props,
      site_label_color: `#00ff00`,
      site_label_bg_color: `color-mix(in srgb, #123456 70%, transparent)`,
    }
    await tick()

    const opacity_input = doc_query<HTMLInputElement>(
      `[data-key="site_label_bg_opacity"] input[type="number"]`,
    )
    expect(
      target.querySelector<HTMLInputElement>(`input[aria-label="Site label color"]`)?.value,
    ).toBe(`#00ff00`)
    expect(
      target.querySelector<HTMLInputElement>(`input[aria-label="Site label background color"]`)
        ?.value,
    ).toBe(`#123456`)
    expect(opacity_input.valueAsNumber).toBe(0.7)

    // zero opacity collapses to `transparent` rather than an equivalent color-mix, and the
    // swatch keeps the hex so raising the slider again brings the same color back
    await type_into(opacity_input, `0`)
    expect(state.scene_props.site_label_bg_color).toBe(`transparent`)
    await type_into(opacity_input, `0.5`)
    expect(state.scene_props.site_label_bg_color).toBe(
      `color-mix(in srgb, #123456 50%, transparent)`,
    )
  })

  // An empty label color follows the viewer's text color, read off the pane (a widget or
  // fullscreen viewer can be darker than the page root), so the swatch shows that and
  // re-resolves when the theme flips, without writing it back into the setting. Set on the
  // pane itself: happy-dom doesn't inherit custom properties.
  test(`empty site label color shows the theme text color`, async () => {
    const initial_mode = theme_state.mode
    try {
      const state = scene_state({ show_site_labels: true, site_label_color: `` })
      await mount_bound_controls(state)
      const pane_style = doc_query(`.controls-pane`).style
      pane_style.setProperty(`--text-color`, `#13579b`)
      theme_state.mode = initial_mode === `dark` ? `light` : `dark`
      await tick()
      const label_color_input = doc_query<HTMLInputElement>(
        `input[aria-label="Site label color hex"]`,
      )
      expect(label_color_input.value).toBe(`#13579b`)
      pane_style.setProperty(`--text-color`, `#eeeeee`)
      theme_state.mode = initial_mode
      await tick()
      expect(label_color_input.value).toBe(`#eeeeee`)
      expect(state.scene_props.site_label_color).toBe(``)
    } finally {
      theme_state.mode = initial_mode
    }
  })

  test(`updates coloring when the selected property changes or disappears`, async () => {
    const state = $state<{ atom_color_config: AtomColorConfig; structure: AnyStructure }>({
      structure: property_structure,
      atom_color_config: {
        mode: `property`,
        property_key: `charge`,
        color_scale: DEFAULTS.structure.atom_color_scale,
        scale_type: `continuous`,
      },
    })
    await mount_bound_controls(state)
    await choose(`atom_color_property_key`, CNA_TYPE_PROPERTY)
    expect(state.atom_color_config).toMatchObject({
      property_key: CNA_TYPE_PROPERTY,
      scale_type: `categorical`,
    })
    state.structure = simple_structure
    await tick()
    expect(state.atom_color_config).toStrictEqual(DEFAULT_ATOM_COLOR_CONFIG)
  })

  test(`polyhedra center checkbox tracks configured intent, not just render state`, async () => {
    const state = scene_state({
      show_polyhedra: `crystals` as const,
      polyhedra_included_elements: [`O`],
      polyhedra_excluded_elements: [] as string[],
    })
    const fe_oxide = make_crystal(10, [
      [`Fe`, [0, 0, 0], 3],
      [`O`, [0.15, 0, 0], -2],
    ])

    // nothing rendered yet (e.g. O blocked by CN cap), but O is force-included
    const target = await mount_bound_controls(state, {
      structure: fe_oxide,
      polyhedra_rendered_elements: [],
    })

    const center_checkbox = (symbol: string) =>
      find_label(target, symbol, true)?.querySelector<HTMLInputElement>(
        `input[type="checkbox"]`,
      )

    // force-included element shows checked even when not (yet) rendered
    expect(center_checkbox(`O`)?.checked).toBe(true)
    // a non-included, non-rendered element stays unchecked
    expect(center_checkbox(`Fe`)?.checked).toBe(false)
    // 2-letter symbols stay one chip, not split into F + e by string iteration
    expect(find_label(target, `F`, true)).toBeUndefined()
    expect(find_label(target, `e`, true)).toBeUndefined()

    // toggling the force-included element off must be reversible from the same control
    center_checkbox(`O`)?.dispatchEvent(new Event(`change`, { bubbles: true }))
    await tick()
    expect(state.scene_props.polyhedra_included_elements).not.toContain(`O`)
    expect(center_checkbox(`O`)?.checked).toBe(false)
    center_checkbox(`Fe`)?.dispatchEvent(new Event(`change`, { bubbles: true }))
    await tick()
    expect(state.scene_props.polyhedra_included_elements).toContain(`Fe`)
    expect(center_checkbox(`Fe`)?.checked).toBe(true)
  })

  test(`numeric center choices reuse fixed topology and update when species change`, async () => {
    const view = new FrameView()
    const frame = create_numeric_md_frame(
      new Float64Array([0, 0, 0, 1, 0, 0]),
      new Uint8Array([26, 8]),
      undefined,
      undefined,
      0,
      {},
      [],
    )
    let structure = $state.raw(view.update(frame).structure)
    const target = await mount_controls({
      get structure() {
        return structure
      },
      controls_open: true,
    })
    expect(find_label(target, `Fe`, true)).toBeDefined()
    const iterate = vi.spyOn(frame.sites, Symbol.iterator)
    structure = view.update({ ...frame, coordinates: frame.coordinates.slice() }).structure
    await tick()
    expect(iterate).not.toHaveBeenCalled()
    expect(find_label(target, `Fe`, true)).toBeDefined()
    iterate.mockRestore()
    structure = view.update({
      ...frame,
      sites: new Uint8Array([14, 8]),
      topology: { kind: `fixed-order`, revision: 1 },
    }).structure
    await tick()
    expect(find_label(target, `Fe`, true)).toBeUndefined()
    expect(find_label(target, `Si`, true)).toBeDefined()
  })

  // oxfmt-ignore
  test.each<Partial<StructureSettings>>([
    {},
    { atom_radius: undefined, polyhedra_color: undefined, trajectory_line_elements: undefined },
    { atom_radius: DEFAULTS.structure.atom_radius, polyhedra_color: DEFAULTS.structure.polyhedra_color,
      polyhedra_color_mode: DEFAULTS.structure.polyhedra_color_mode, polyhedra_included_elements: [],
      trajectory_line_elements: null },
  ])(`row resets preserve caller-owned settings and omitted keys: %j`, async (initial) => {
    const state = scene_state({
      show_polyhedra: `always`,
      show_trajectory_lines: true,
      trajectory_line_trail_frames: 0,
      ...initial,
    })
    const expected = { ...state.scene_props }
    const stream = make_position_stream(
      [
        [
          [0, 0, 0],
          [1, 0, 0],
        ],
      ],
      [`H`, `He`],
    )
    const target = await mount_bound_controls(state, { trajectory_position_stream: stream })
    expect(state.scene_props).toStrictEqual(expected)
    expect(target.querySelector(`.setting-reset-button`)).toBeNull()

    state.scene_props = {
      ...state.scene_props,
      atom_radius: 2,
      polyhedra_color_mode: `custom`,
      polyhedra_color: `#123456`,
      polyhedra_excluded_elements: [`Fe`],
      polyhedra_included_elements: [`O`],
      trajectory_line_elements: [`H`],
    }
    await tick()
    await fire(find_label(target, `He`, true)?.querySelector(`input`))
    expect(state.scene_props.trajectory_line_elements).toStrictEqual([`H`, `He`])
    for (const key of [
      `atom_radius`,
      `polyhedra_color_mode`,
      `polyhedra_centers`,
      `trajectory_line_elements`,
    ])
      await reset_row(key)
    expect(state.scene_props).toStrictEqual(expected)
    expect(target.querySelector(`.setting-reset-button`)).toBeNull()
  })

  test.each<Partial<StructureSettings>>([
    {},
    { vector_configs: undefined },
    { vector_configs: {} },
    { vector_configs: { magmom: { visible: true, color: `#abcdef`, scale: 3 } } },
    { vector_configs: { force: {} } },
    { vector_configs: { force: { visible: undefined, color: undefined, scale: undefined } } },
    { vector_configs: { force: { color: null, scale: null } } },
    { vector_configs: { force: { visible: true } } },
    { vector_configs: { force: { visible: true, color: `#2468ac`, scale: 4 } } },
  ])(`vector resets preserve nested ownership and other rows' edits: %j`, async (initial) => {
    const state = scene_state(initial)
    const expected = $state.snapshot(state.scene_props)
    const target = await mount_bound_controls(state, { structure: vector_structure })
    set_input(
      doc_query<HTMLInputElement>(`[data-key="vector_scale:force"] input[type="number"]`),
      `2.5`,
    )
    await tick()
    expect(state.scene_props.vector_configs?.force).toStrictEqual({
      ...expected.vector_configs?.force,
      scale: 2.5,
    })
    expect(
      target.querySelector(`[data-key="vector_config:force"] .setting-reset-button`),
    ).toBeNull()

    const force_toggle = `[data-key="vector_config:force"] input[type="checkbox"]`
    await fire(doc_query(force_toggle))
    // Returning to the displayed default still leaves an override when visible was omitted.
    if (expected.vector_configs?.force?.visible === undefined) {
      await fire(doc_query(force_toggle))
      expect(state.scene_props.vector_configs?.force?.visible).toBe(true)
    }
    await reset_row(`vector_config:force`)
    expect(state.scene_props.vector_configs?.force).toStrictEqual({
      ...expected.vector_configs?.force,
      scale: 2.5,
    })
    const color = doc_query<HTMLInputElement>(
      `[data-key="vector_config:force"] input[type="color"]`,
    )
    await commit_value(color, `#123456`)
    await reset_row(`vector_scale:force`)
    expect(state.scene_props.vector_configs?.force).toStrictEqual({
      ...expected.vector_configs?.force,
      color: `#123456`,
    })
    await reset_row(`vector_config:force`)
    expect(state.scene_props).toStrictEqual(expected)
    expect(target.querySelector(`.setting-reset-button`)).toBeNull()
  })

  // Spin output carries a key per (s, l, m) multipole: its components share one toggle,
  // swatch, scale and reset per category instead of flooding the visibility grid
  test(`groups vector components into one row per category`, async () => {
    const spin_keys = [`spin_l0_norm`, `spin_l1_norm`, `spin_s0_l0_m0`, `spin_s0_l1_m-1`]
    const structure = with_site_props({
      force: [0.1, 0, 0],
      ...Object.fromEntries(spin_keys.map((key) => [key, [0, 0.1, 0]])),
    })
    const state = scene_state({})
    const target = await mount_bound_controls(state, {
      structure,
      vector_series_keys: [`velocity`, `spin_s0_l0_m0`],
    })
    const row_keys = (prefix: string) =>
      [...target.querySelectorAll(`[data-key^="${prefix}:"]`)].map((row) =>
        row.getAttribute(`data-key`),
      )
    expect(row_keys(`vector_config`)).toStrictEqual(
      [`force`, `spin_norm`, `spin`].map((category) => `vector_config:${category}`),
    )
    // the scale mode row follows the shown keys with series-wide maxima: an absent one
    // (velocity) never counts, a spin component only until its category is hidden
    const mode_row = () => target.querySelector(`[data-key="vector_scale_mode"]`)
    expect(mode_row()).not.toBeNull()
    doc_query<HTMLInputElement>(
      `[data-key="vector_config:spin"] input[type="checkbox"]`,
    ).click()
    await tick()
    expect(mode_row()).toBeNull()
    const { vector_configs } = state.scene_props
    expect(spin_keys.map((key) => vector_configs?.[key]?.visible)).toStrictEqual([
      undefined,
      undefined,
      false,
      false,
    ])
    // a hidden category drops its scale row
    expect(row_keys(`vector_scale`)).toStrictEqual([
      `vector_scale:force`,
      `vector_scale:spin_norm`,
    ])
    await reset_row(`vector_config:spin`)
    expect(state.scene_props).toStrictEqual({})
  })

  // While the host's series maxima are pending (a trajectory scan), "Scale to" shows disabled
  // with the reason as its tooltip, so the pane keeps its shape when the scan completes
  test.each([
    [`pending`, true, [], `disabled`],
    [`known`, false, [`force`], `enabled`],
    [`none`, false, [], `absent`],
  ])(
    `%s series maxima: the scale mode row is %4$s`,
    async (_label, pending, keys, expected) => {
      const target = await mount_bound_controls(scene_state({}), {
        structure: with_site_props({ force: [0.1, 0, 0] }),
        vector_series_keys: keys,
        vector_series_pending: pending,
      })
      const mode_row = target.querySelector<HTMLElement>(`[data-key="vector_scale_mode"]`)
      const select = mode_row?.querySelector(`select`)
      expect(select ? (select.disabled ? `disabled` : `enabled`) : `absent`).toBe(expected)
      expect(mode_row?.classList.contains(`disabled`) ?? false).toBe(pending)
      if (pending) expect(mode_row?.dataset.description).toMatch(/once every frame's vectors/)
    },
  )

  // Section resets include site-vector scales stored in vector_configs.
  test(`offers section resets only after changes and restores defaults`, async () => {
    // every key defined at its default, so the mount-time snapshot the reset offer compares
    // against isn't perturbed by `bind:` writing back into an undefined prop
    const vector_defaults: StructureSettings['vector_configs'] = default_vector_configs([
      `force`,
      `magmom`,
    ])
    const state = $state({
      scene_props: {
        ...DEFAULTS.structure,
        atom_radius: 1.4,
        vector_configs: vector_defaults,
      },
    })

    const target = await mount_bound_controls(state, {
      structure: vector_structure,
      displacement_summary: { rmsd: 0.12, max_displacement: 0.34, error: null },
    })
    const reset_button = (section: string) =>
      target.querySelector<HTMLButtonElement>(
        `button[aria-label="Restore ${section} to initial values"]`,
      )
    // nothing differs from the mount-time snapshot yet, so no section offers a reset
    const sections = [`displacement overlay`, `atoms`, `polyhedra`, `site vectors`]
    for (const section of [...sections, `visibility`])
      expect(reset_button(section), section).toBeNull()

    await fire(doc_query(`[data-key="polyhedra_show_edges"] input`))
    expect(state.scene_props.polyhedra_show_edges).toBe(false)
    const edges = doc_query(`[data-key="polyhedra_show_edges"]`)
    expect(edges.querySelector(`.setting-reset-button`)).toBeNull()
    expect(edges.dataset.resettable).toBeUndefined()
    expect(reset_button(`polyhedra`)).not.toBeNull()
    await fire(reset_button(`polyhedra`))
    expect(state.scene_props.polyhedra_show_edges).toBe(true)
    expect(reset_button(`polyhedra`)).toBeNull()

    state.scene_props.polyhedra_color_mode = `custom`
    state.scene_props.polyhedra_color = `#123456`
    await tick()
    // the reset names the row, not the color input nested in it
    expect(
      doc_query(`[data-key="polyhedra_color_mode"] .setting-reset-button`).getAttribute(
        `aria-label`,
      ),
    ).toBe(`Restore color to initial value`)
    await reset_row(`polyhedra_color_mode`)
    const { polyhedra_color_mode, polyhedra_color } = DEFAULTS.structure
    expect(state.scene_props).toMatchObject({ polyhedra_color_mode, polyhedra_color })
    expect(reset_button(`polyhedra`)).toBeNull()

    const magmom_scale = doc_query<HTMLInputElement>(
      `[data-key="vector_scale:magmom"] input[type="number"]`,
    )
    set_input(magmom_scale, `2.5`)

    state.scene_props.displacement_arrow_color = `#123456`
    state.scene_props.atom_radius = 2.2
    state.scene_props.polyhedra_excluded_elements = [`O`]
    await tick()
    const magmom_config = state.scene_props.vector_configs?.magmom
    if (!magmom_config) throw new Error(`magmom vector config is missing`)
    expect(magmom_config.scale).toBe(2.5)
    expect(reset_button(`visibility`)).toBeNull()

    magmom_config.color = `#ff0000`
    await tick()
    expect(reset_button(`visibility`)).not.toBeNull()
    await fire(reset_button(`visibility`))
    expect(state.scene_props.vector_configs?.magmom).toMatchObject({
      color: vector_defaults.magmom?.color,
      scale: 2.5,
    })

    for (const section of sections) reset_button(section)?.click()
    await tick()

    expect(state.scene_props.displacement_arrow_color).toBe(
      DEFAULTS.structure.displacement_arrow_color,
    )
    expect(state.scene_props.atom_radius).toBe(1.4)
    expect(state.scene_props.polyhedra_excluded_elements).toStrictEqual([])
    expect(state.scene_props.vector_configs?.magmom?.scale).toBeNull()
  })

  test(`refreshes site-vector reset snapshots when vector keys change`, async () => {
    const structure_with_vector = (key: string) => with_site_props({ [key]: [0.1, 0.2, 0.3] })
    const state = $state({
      structure: structure_with_vector(`force`),
      scene_props: { ...DEFAULTS.structure },
    })
    const target = await mount_bound_controls(state, { persist_settings: false })
    const restore = `button[aria-label="Restore site vectors to initial values"]`
    state.structure = structure_with_vector(`magmom`)
    await tick()
    expect(target.querySelector(restore)).toBeNull()
    state.scene_props.vector_scale = 2
    state.structure = structure_with_vector(`force`)
    await tick()
    expect(target.querySelector(restore)).toBeNull()
    state.scene_props.vector_scale = 3
    await tick()
    await fire(doc_query(restore))
    expect(state.scene_props.vector_scale).toBe(2)
  })

  // oxfmt-ignore
  test.each<[string, TrajectoryPositionStream | null | undefined, boolean, boolean, boolean]>([
    [`hidden without a stream slot`, undefined, false, false, false],
    [`toggle only while stream is pending`, null, false, true, false],
    [`length controls once a stream arrives`, trail_stream(), true, true, true],
    [`length controls stay gated on the trails toggle`, trail_stream(), false, true, false],
  ])(`trajectory trails chrome: %s`, async (_desc, stream, show_trails, has_toggle, has_length) => {
    const target = await mount_bound_controls(
      { scene_props: { show_trajectory_lines: show_trails } },
      { trajectory_position_stream: stream },
    )
    expect(Boolean(find_label(target, `Show trajectory trails`))).toBe(has_toggle)
    expect(target.textContent?.includes(`Trail length`) ?? false).toBe(has_length)
  })

  test(`explains unavailable multi-view and enables it when space becomes available`, async () => {
    const reason = `Requires at least 600×400 px. Enlarge the viewer or use fullscreen.`
    const state = $state<{ multi_view: boolean; multi_view_unavailable_reason?: string }>({
      multi_view: false,
      multi_view_unavailable_reason: reason,
    })
    const target = await mount_controls(bind_props({ controls_open: true }, state))

    const multi_view_row = find_label(target, `Multi-view grid`)
    const multi_view_input = multi_view_row?.querySelector<HTMLInputElement>(`input`)
    expect(multi_view_input?.disabled).toBe(true)
    const hint_id = multi_view_input?.getAttribute(`aria-describedby`) ?? ``
    expect(document.querySelector(`#${hint_id}`)?.textContent).toContain(reason)

    state.multi_view = true
    await tick()
    expect(multi_view_input?.disabled).toBe(false)
    multi_view_input?.click()
    expect(state.multi_view).toBe(false)

    state.multi_view_unavailable_reason = undefined
    await tick()
    expect(multi_view_input?.disabled).toBe(false)
    multi_view_input?.click()
    expect(state.multi_view).toBe(true)
  })
})
