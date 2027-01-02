import { DEFAULTS, enum_labels, SETTINGS_CONFIG } from '#lib/settings.ts'
import IsosurfaceControls from '#lib/isosurface/IsosurfaceControls.svelte'
import VolumeSliceControls from '#lib/isosurface/VolumeSliceControls.svelte'
import { create_volume_slice_settings } from '#lib/isosurface/slice-settings.ts'
import { to_color_scale_config } from '#lib/plot/core/scales.ts'
import {
  auto_isosurface_settings,
  DEFAULT_ISOSURFACE_SETTINGS,
  type IsosurfaceLayer,
  type IsosurfaceSettings,
  type VolumetricData,
  type VolumeSource,
  type VolumeProvider,
} from '#lib/isosurface/types.ts'
import { flushSync, mount } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import {
  bind_props,
  doc_query,
  expect_labelled_settings_grid,
  option_texts,
  query,
  reset_section,
  set_input,
  set_select,
} from '../setup.ts'
import {
  make_grid,
  make_volume as make_volume_fixture,
  remote_volume,
} from '../test-fixtures.ts'

// Minimal VolumetricData fixture for testing controls (2x2x2 grid with values 1..8)
const make_volume = (overrides?: Partial<VolumetricData>): VolumetricData =>
  make_volume_fixture(
    make_grid(2, 2, 2, (idx_x, idx_y, idx_z) => idx_x * 4 + idx_y * 2 + idx_z + 1),
    { data_range: { min: 1, max: 8, abs_max: 8, mean: 4.5 }, ...overrides },
  )

const make_layer = (
  volume_id = `0`,
  overrides: Partial<IsosurfaceLayer> = {},
): IsosurfaceLayer => ({
  isovalue: 2,
  color: `#ff0000`,
  opacity: 0.8,
  visible: true,
  show_negative: false,
  negative_color: `#0000ff`,
  volume_id,
  ...overrides,
})
const two_volumes = () => [
  make_volume({ label: `density.cube` }),
  make_volume({ id: `1`, label: `esp.cube` }),
]
const find_label = (text: string): HTMLLabelElement | undefined =>
  Array.from(document.querySelectorAll(`label`)).find((label) =>
    label.textContent?.includes(text),
  )

const click_button = (label: string) => {
  doc_query<HTMLButtonElement>(`button[aria-label="${label}"]`).click()
  flushSync()
}
const change_value = (
  input: HTMLInputElement | HTMLSelectElement | null | undefined,
  value: string,
) => {
  if (!input) throw new Error(`input not found`)
  input.value = value
  input.dispatchEvent(new Event(`change`, { bubbles: true }))
  flushSync()
}

// a partial entry (`-` on the way to `-3`) reads as `` but is flagged by badInput
const enter_partial = (
  input: HTMLInputElement,
  enter: (input: HTMLInputElement, value: string) => void,
) => {
  Object.defineProperty(input, `validity`, { value: { badInput: true }, configurable: true })
  enter(input, ``)
  Reflect.deleteProperty(input, `validity`)
}

const mount_controls = (
  props?: Partial<{
    settings: IsosurfaceSettings
    volumes: VolumeSource[]
    volume_provider: VolumeProvider
    active_volume_id: string
  }>,
) => {
  let settings = $state.raw(props?.settings ?? { ...DEFAULT_ISOSURFACE_SETTINGS })
  const state_props = $state({
    volumes: [make_volume()],
    active_volume_id: `0`,
    ...props,
    get settings() {
      return settings
    },
    set settings(value) {
      settings = value
    },
  })
  mount(IsosurfaceControls, { target: document.body, props: state_props })
  flushSync()
  return state_props
}

const mount_layers = (
  layers: IsosurfaceLayer[],
  options: { volumes?: VolumetricData[]; active_volume_id?: string } = {},
) =>
  mount_controls({
    volumes: two_volumes(),
    settings: { ...DEFAULT_ISOSURFACE_SETTINGS, layers },
    ...options,
  })

describe(`IsosurfaceControls`, () => {
  test(`the finish select edits surface_finish and leaves the layers alone`, async () => {
    const original = [make_layer(`0`, { show_negative: true, opacity: 0.6 })]
    const state = mount_layers(original)
    const select = doc_query(
      `select:has(option[value="translucent_shell"])`,
      HTMLSelectElement,
    )
    // the tooltip opens from the label, as in the other rows
    const label = query(select.closest(`label`) ?? document, `span`)
    label.dispatchEvent(new PointerEvent(`pointerover`, { bubbles: true }))
    await vi.waitFor(() =>
      expect(doc_query(`[role="tooltip"]`).textContent).toBe(
        SETTINGS_CONFIG.isosurface.surface_finish.description,
      ),
    )
    expect([...select.options].map(({ value }) => value)).toStrictEqual(
      Object.keys(enum_labels(SETTINGS_CONFIG.isosurface.surface_finish)),
    )
    expect(select.value).toBe(DEFAULTS.isosurface.surface_finish)
    set_select(select, `unlit`)
    flushSync()
    expect(state.settings.surface_finish).toBe(`unlit`)
    expect(state.settings.layers).toStrictEqual(original)
  })
  test.each([
    {
      desc: `single volume`,
      volumes: undefined as VolumetricData[] | undefined,
      color_by_options: [`None (solid)`, `Volume 1`],
    },
    {
      desc: `multi volume`,
      volumes: [
        make_volume({ label: `charge density` }),
        make_volume({ id: `1`, label: `magnetization` }),
      ],
      color_by_options: [`None (solid)`, `charge density`, `magnetization`],
    },
  ])(
    `$desc chrome: one layer row per layer, Color by and Surface of list every volume`,
    ({ volumes, color_by_options }) => {
      mount_layers([make_layer(`0`)], { volumes: volumes ?? [make_volume()] })
      const slider = doc_query<HTMLInputElement>(`input[type="range"]`)
      expect(Number(slider.max)).toBeCloseTo(8)
      expect(document.querySelectorAll(`.layer-row input[type="range"]`)).toHaveLength(2)
      expect(document.querySelectorAll(`.volume-group`)).toHaveLength(volumes?.length ?? 1)
      if (!volumes) {
        expect_labelled_settings_grid(document, { section_selector: `.isosurface-settings` })
      }
      const color_by = find_label(`Color by`)?.querySelector<HTMLSelectElement>(`select`)
      expect(option_texts(color_by)).toStrictEqual(color_by_options)
      // a lone volume has nothing to move its surface to
      const surface_of = find_label(`Surface of`)?.querySelector<HTMLSelectElement>(`select`)
      expect(option_texts(surface_of)).toStrictEqual(volumes ? color_by_options.slice(1) : [])
    },
  )

  test.each([
    { show_negative: false, n_layers: 1 },
    { show_negative: true, n_layers: 1 },
    { show_negative: false, n_layers: 2 },
  ])(`negative lobe toggles $n_layers layers`, ({ show_negative, n_layers }) => {
    const props = mount_layers(
      Array.from({ length: n_layers }, () => make_layer(`0`, { show_negative })),
      { volumes: [make_volume()] },
    )
    const checkbox = find_label(`Neg. lobe`)?.querySelector<HTMLInputElement>(`input`)
    if (!checkbox) throw new Error(`Neg. lobe checkbox not found`)
    expect(checkbox.checked).toBe(show_negative)
    // every colour input is named: one per surface, plus one per negative lobe
    const named_colors = `input[aria-label="Surface color"], input[aria-label="Negative lobe color"]`
    expect(document.querySelectorAll(named_colors)).toHaveLength(
      n_layers * (show_negative ? 2 : 1),
    )
    checkbox.checked = !show_negative
    checkbox.dispatchEvent(new Event(`change`, { bubbles: true }))
    flushSync()
    expect(props.settings.layers.map((layer) => layer.show_negative)).toStrictEqual(
      Array(n_layers).fill(!show_negative),
    )
    expect(document.querySelectorAll(named_colors)).toHaveLength(
      n_layers * (show_negative ? 1 : 2),
    )
  })

  test(`the negative lobe's swatch shows the surface color it falls back to`, () => {
    const layer = make_layer(`0`, { show_negative: true, color: `#ff8800` })
    mount_layers([{ ...layer, negative_color: undefined }], { volumes: [make_volume()] })
    const swatch = doc_query<HTMLInputElement>(`input[aria-label="Negative lobe color"]`)
    expect(swatch.value).toBe(`#ff8800`)
  })

  test.each([`Wireframe`, `Halo`])(`%s edits notify a raw caller, keep layers`, (label) => {
    const initial = { ...DEFAULT_ISOSURFACE_SETTINGS, layers: [make_layer()] }
    const props = mount_controls({ settings: initial })
    const input = find_label(label)?.querySelector<HTMLInputElement>(`input`)
    if (!input) throw new Error(`${label} input not found`)
    if (label === `Wireframe`) input.click()
    else set_input(input, `0.25`)
    flushSync()
    expect(props.settings).not.toBe(initial)
    expect(props.settings.layers).toBe(initial.layers)
    expect(props.settings[label === `Wireframe` ? `wireframe` : `halo`]).toBe(
      label === `Wireframe` ? true : 0.25,
    )
    // Halo's number field and slider show the same value
    if (label === `Halo`) {
      const fields = find_label(label)?.querySelectorAll<HTMLInputElement>(`input`) ?? []
      expect([...fields].map(({ type, value }) => [type, value])).toStrictEqual([
        [`number`, `0.25`],
        [`range`, `0.25`],
      ])
      set_input(input, ``) // a field being retyped must not store an empty value
      flushSync()
      expect(props.settings.halo).toBe(0.25)
    }
  })

  // Reset mirrors a fresh file load (auto_isosurface_settings): one auto layer on volume 0,
  // further volumes stay available as colour sources or for manually added surfaces
  test.each([`initial`, `layer edit`, `new volume`])(`reset after %s`, async (scenario) => {
    const volumes = two_volumes()
    const settings = auto_isosurface_settings(volumes[0])
    settings.interpolation = `cubic`
    if (scenario === `initial`) settings.layers[0].opacity = 0.2
    const props = mount_controls({ volumes, settings })
    if (scenario === `new volume`) props.volumes = [make_volume({ id: `new` })]
    else if (scenario === `layer edit`)
      props.settings = { ...props.settings, layers: [make_layer(`0`, { opacity: 0.2 })] }
    flushSync()
    await reset_section(`isosurface`)
    expect(props.settings).toStrictEqual({
      ...auto_isosurface_settings(props.volumes[0]),
      interpolation: `cubic`,
    })
  })

  test(`cross-section reset restores the first volume and authored nondefault settings`, async () => {
    const props = $state({
      volumes: two_volumes(),
      active_volume_id: `1`,
      settings: create_volume_slice_settings({ position: 0.2, render_mode: `contours` }),
    })
    mount(VolumeSliceControls, { target: document.body, props: bind_props({}, props) })
    flushSync()
    await reset_section(`cross-section`)
    expect(props.active_volume_id).toBe(`0`)
    expect(props.settings).toStrictEqual(create_volume_slice_settings())
  })

  test(`cross-section Auto keeps the RdBu default; bound edits pin one end, skip partial entries`, () => {
    const props = $state({
      volumes: two_volumes(),
      settings: create_volume_slice_settings({ color_scale: { value_range: [-1, 1] } }),
    })
    mount(VolumeSliceControls, { target: document.body, props: bind_props({}, props) })
    flushSync()
    const colormap = doc_query<HTMLSelectElement>(`select[aria-label="Slice colormap"]`)
    expect(colormap.value).toBe(`interpolateRdBu`)
    const [min_input, max_input] = [`minimum`, `maximum`].map((bound) =>
      doc_query<HTMLInputElement>(`input[aria-label="Slice color ${bound}"]`),
    )
    // Auto on a scheme-less color_scale keeps the RdBu default
    Array.from(document.querySelectorAll(`button`))
      .find((button) => button.textContent?.trim() === `Auto`)
      ?.click()
    flushSync()
    expect(props.settings.color_scale).toStrictEqual({
      scheme: `interpolateRdBu`,
      value_range: undefined,
    })
    const value_range = () =>
      to_color_scale_config(props.settings.color_scale ?? `interpolateRdBu`).value_range
    set_input(min_input, `-1`)
    set_input(max_input, `5`)
    expect(value_range()).toStrictEqual([-1, 5])
    enter_partial(min_input, set_input)
    expect(value_range()).toStrictEqual([-1, 5])
    // an emptied end returns to auto alone (not re-seeded from the data range); both drop it
    set_input(min_input, ``)
    expect(value_range()).toStrictEqual([null, 5])
    set_input(max_input, ``)
    expect(value_range()).toBeUndefined()
    set_input(min_input, `2`)
    expect(value_range()).toStrictEqual([2, null])
  })
})

describe(`IsosurfaceControls multi-volume`, () => {
  const find_select_with_option = (text: string) =>
    Array.from(document.querySelectorAll(`select`)).find((select) =>
      Array.from(select.options).some((opt) => opt.textContent?.includes(text)),
    )
  const mount_colored = (layer: Partial<IsosurfaceLayer> = {}, volumes = two_volumes()) =>
    mount_layers(
      [make_layer(`0`, { color_volume_id: `1`, color_scale: `interpolateRdBu`, ...layer })],
      { volumes },
    )
  const edit_min_bound = () =>
    change_value(doc_query<HTMLInputElement>(`input[aria-label="Color range minimum"]`), `2.5`)
  const change_color_scale = (label: string) => {
    const input = doc_query<HTMLInputElement>(
      `input[aria-label="Colormap for sampled values"]`,
    )
    input.dispatchEvent(new MouseEvent(`mouseup`, { bubbles: true }))
    flushSync()
    const option = Array.from(document.querySelectorAll<HTMLElement>(`[role="option"]`)).find(
      (element) => element.textContent?.includes(label),
    )
    if (!option) throw new Error(`color scale ${label} not found`)
    option.click()
    flushSync()
  }

  test.each([`geometry`, `scalars`] as const)(
    `only offers remote fields for %s`,
    async (operation) => {
      const [remote, local] = two_volumes()
      const props = mount_controls({
        volumes: [remote_volume(remote), local],
        volume_provider: { [operation]: vi.fn() },
        settings: { ...DEFAULT_ISOSURFACE_SETTINGS, layers: [make_layer(local.id)] },
      })
      const geometry = operation === `geometry`
      const choices = (label: string) =>
        [...(find_label(label)?.querySelector(`select`)?.options ?? [])].map(
          (option) => option.value,
        )
      expect(choices(`Surface of`)).toStrictEqual(
        geometry ? [remote.id, local.id] : [local.id],
      )
      expect(choices(`Color by`)).toStrictEqual(
        geometry ? [``, local.id] : [``, remote.id, local.id],
      )
      expect(
        Boolean(document.querySelector(`[aria-label="Add surface for density.cube"]`)),
      ).toBe(geometry)
      await reset_section(`isosurface`)
      expect(props.settings.layers[0].volume_id).toBe(geometry ? remote.id : local.id)
    },
  )

  test(`groups surfaces under their geometry volume`, () => {
    mount_layers([make_layer(`0`), make_layer(`0`), make_layer(`1`)])
    const groups = document.querySelectorAll(`.volume-group`)
    expect(groups).toHaveLength(2)
    expect(groups[0].querySelectorAll(`.layer-row`)).toHaveLength(2)
    expect(groups[1].querySelectorAll(`.layer-row`)).toHaveLength(1)
    expect(groups[0].querySelector(`.volume-label`)?.textContent).toBe(`density.cube`)
    expect(groups[0].querySelector(`.volume-dims`)?.textContent).toBe(`2×2×2`)
  })

  test.each([
    { min: 1, max: 8, text: `1–8` },
    // a density's vacuum sits at ~1e-125: zero at this volume's scale
    { min: 9.43e-125, max: 13.4, text: `0–13.4` },
    { min: -0.012345, max: 1234.5, text: `−0.0123–1.23e3` },
  ])(`volume header shows the [$min, $max] data range as $text`, ({ min, max, text }) => {
    const abs_max = Math.max(Math.abs(min), Math.abs(max))
    mount_layers([make_layer(`0`)], {
      volumes: [make_volume({ data_range: { min, max, abs_max, mean: 0 } })],
    })
    expect(doc_query(`.volume-group .volume-range`).textContent).toBe(text)
  })

  // A volume without surfaces offers a labelled add button in its body (the header's bare "+"
  // is easy to miss); with surfaces, the header "+" adds another shell
  test(`an empty volume offers Add surface in its body, a filled one in its header`, () => {
    mount_layers([make_layer(`0`)])
    const group = (idx: number) => document.querySelectorAll(`.volume-group`)[idx]
    expect(group(0).querySelector(`.empty-volume`)).toBeNull()
    expect(group(0).querySelector(`.volume-header .icon-btn`)?.textContent).toBe(`+`)
    expect(group(1).querySelector(`.empty-volume .add-surface`)?.textContent).toBe(
      `+ Add surface`,
    )
    expect(group(1).querySelector(`.volume-note`)?.textContent).toBe(
      `still usable as a color source`,
    )

    click_button(`Add surface for esp.cube`)
    expect(group(1).querySelectorAll(`.layer-row`)).toHaveLength(1)
    expect(group(1).querySelector(`.empty-volume`)).toBeNull()
  })

  test(`repeated add-surface clicks on one volume add distinct shells`, () => {
    const props = mount_layers([])
    // the first click swaps the empty volume's body button for the header "+"
    for (let click = 0; click < 3; click++) click_button(`Add surface for esp.cube`)
    const esp_layers = props.settings.layers.filter((layer) => layer.volume_id === `1`)
    expect(esp_layers).toHaveLength(3)
    // abs_max = 8: shells at 20%, 80%, 50%
    expect(esp_layers.map((layer) => layer.isovalue)).toStrictEqual([1.6, 6.4, 4])
    expect(esp_layers.map((layer) => layer.opacity)).toStrictEqual([0.6, 0.8, 0.7])
    expect(new Set(esp_layers.map((layer) => layer.color)).size).toBe(3)
    // Shell count is per volume: the other volume's first surface is still the 20% envelope
    click_button(`Add surface for density.cube`)
    const density_layer = props.settings.layers.find((layer) => layer.volume_id === `0`)
    expect(density_layer).toMatchObject({ isovalue: 1.6, opacity: 0.6 })
    expect(props.active_volume_id).toBe(`0`)
  })

  // Issue #478: one select moves a surface between e.g. ELF spin up and spin down
  test.each([
    { desc: `keeps an isovalue the new volume reaches`, max: 8, isovalue: 2 },
    { desc: `re-fits an isovalue beyond the new volume`, max: 1, isovalue: 0.2 },
  ])(`Surface of select $desc`, ({ max, isovalue }) => {
    const volumes = [
      make_volume({ label: `ELF (spin up)` }),
      make_volume({
        id: `1`,
        label: `ELF (spin down)`,
        data_range: { min: 0, max, abs_max: max, mean: max / 2 },
      }),
    ]
    const props = mount_layers([make_layer(`0`, { opacity: 0.4 })], { volumes })
    change_value(find_label(`Surface of`)?.querySelector(`select`), `1`)
    expect(props.settings.layers).toStrictEqual([
      make_layer(`1`, { opacity: 0.4, isovalue, show_negative: false }),
    ])
    expect(props.active_volume_id).toBe(`1`)
    expect(find_label(`Surface of`)?.querySelector(`select`)?.value).toBe(`1`)
  })

  // The fixture's values span [1, 8] while the slider starts at 8 / 200: below 1 nothing draws.
  // The track labels where surfaces exist and an input just short of it snaps to the first
  // step that still draws one
  test(`isovalue slider marks and snaps to the isovalues that draw a surface`, () => {
    const props = mount_layers([make_layer(`0`, { isovalue: 2 })])
    const track = doc_query(`.volume-group .isovalue-track`)
    expect(
      [...track.querySelectorAll(`.band-tick`)].map((tick) => tick.textContent),
    ).toStrictEqual([`1`, `8`])
    expect(track.querySelectorAll(`.isovalue-histogram path.bars`)).toHaveLength(2)
    const slider = track.querySelector<HTMLInputElement>(`input[aria-label="Isovalue"]`)
    if (!slider) throw new Error(`isovalue slider not found`)
    set_input(slider, `0.92`)
    flushSync()
    // steps sit at 0.04 k: 1.04 is the first above the minimum
    expect(props.settings.layers[0].isovalue).toBeCloseTo(1.04, 12)
    expect(Number(slider.value)).toBeCloseTo(1.04, 12)
  })

  // A weak field (values 1e-6…8e-6) gets a slider over its own [abs_max / 200, abs_max], with
  // no absolute floor on abs_max
  test(`isovalue slider spans a weak field's own range`, () => {
    const weak = make_volume_fixture(
      make_grid(2, 2, 2, (idx_x, idx_y, idx_z) => (idx_x * 4 + idx_y * 2 + idx_z + 1) * 1e-6),
      { data_range: { min: 1e-6, max: 8e-6, abs_max: 8e-6, mean: 4.5e-6 } },
    )
    mount_layers([make_layer(`0`, { isovalue: 2e-6 })], { volumes: [weak] })
    const slider = doc_query<HTMLInputElement>(`.volume-group input[aria-label="Isovalue"]`)
    const [min, max, step, value] = [slider.min, slider.max, slider.step, slider.value]
    expect([min, max, step].map(Number)).toStrictEqual([4e-8, 8e-6, 4e-8])
    expect(Number(value)).toBeCloseTo(2e-6, 15)
  })

  // A removed volume could only come back by reloading its file
  test(`a removed volume restores in place with its surfaces until volumes change`, () => {
    // an HTML label (a slice's colour bar renders it) reads as plain text in the controls
    const volumes = [
      make_volume({ label: `ρ<sub>e</sub>` }),
      make_volume({ id: `1`, label: `esp.cube` }),
    ]
    const props = mount_layers([make_layer(`0`), make_layer(`1`, { isovalue: 3 })], {
      volumes,
    })
    const color_by = find_label(`Color by`)?.querySelector(`select`)
    expect(option_texts(color_by)).toStrictEqual([`None (solid)`, `ρe`, `esp.cube`])
    expect(document.querySelector(`.volume-label`)?.getAttribute(`title`)).toBe(`ρe`)
    click_button(`Remove volume ρe`)
    expect(props.volumes.map(({ id }) => id)).toStrictEqual([`1`])
    expect(props.settings.layers).toStrictEqual([make_layer(`1`, { isovalue: 3 })])
    const groups = document.querySelectorAll(`.volume-group`)
    expect(groups).toHaveLength(1)
    expect(groups[0].querySelector(`.volume-label`)?.textContent).toBe(`esp.cube`)
    expect(groups[0].querySelectorAll(`.layer-row`)).toHaveLength(1)
    expect(document.querySelector(`.removed-volumes button`)?.textContent).toBe(`↺ ρe`)
    click_button(`Restore volume ρe`)
    expect(props.volumes.map(({ id }) => id)).toStrictEqual([`0`, `1`])
    expect(props.settings.layers).toStrictEqual([
      make_layer(`1`, { isovalue: 3 }),
      make_layer(`0`),
    ])
    expect(document.querySelector(`.removed-volumes`)).toBeNull()

    // a volume set changed from outside (a new file) drops what could be restored
    click_button(`Remove volume esp.cube`)
    expect(
      document.querySelector(`button[aria-label="Restore volume esp.cube"]`),
    ).not.toBeNull()
    props.volumes = [make_volume({ id: `fresh`, label: `fresh.cube` })]
    flushSync()
    expect(document.querySelector(`.removed-volumes`)).toBeNull()
  })

  test(`removing the last surface leaves none, and Add surface brings one back`, () => {
    const props = mount_layers([make_layer(`0`)], { volumes: [make_volume()] })
    click_button(`Remove surface`)
    expect(document.querySelectorAll(`.layer-row`)).toHaveLength(0)
    expect(props.settings.layers).toStrictEqual([]) // no implicit resurrection
    // a lone volume is nobody's color source, so no note
    expect(document.querySelector(`.volume-note`)).toBeNull()
    click_button(`Add surface for Volume 1`)
    expect(props.settings.layers).toHaveLength(1)
    expect(document.querySelectorAll(`.layer-row`)).toHaveLength(1)
  })

  test(`color-source UI shows colormap + range; clearing bounds resets them to auto`, () => {
    const props = mount_colored({
      color_scale: { scheme: `interpolateRdBu`, value_range: [-1, 1] },
    })
    const color_scale = doc_query<HTMLInputElement>(
      `input[aria-label="Colormap for sampled values"]`,
    ).closest(`.multiselect`)
    expect(color_scale?.querySelector(`.selected`)?.textContent).toContain(`RdBu`)
    const range_inputs = document.querySelectorAll<HTMLInputElement>(
      `input[aria-label^="Color range "]`,
    )
    expect(
      Array.from(range_inputs, (input) => input.getAttribute(`aria-label`)),
    ).toStrictEqual([`Color range minimum`, `Color range maximum`])
    expect(document.querySelector(`.color-range`)?.textContent).toContain(`Range`)
    expect(Number(range_inputs[0].value)).toBe(-1)
    expect(Number(range_inputs[1].value)).toBe(1)

    const layer_scale = () => props.settings.layers[0].color_scale
    enter_partial(range_inputs[0], change_value)
    expect(layer_scale()).toStrictEqual({ scheme: `interpolateRdBu`, value_range: [-1, 1] })
    // an emptied bound returns to auto alone; both auto drop the range
    change_value(range_inputs[0], ``)
    expect(layer_scale()).toStrictEqual({ scheme: `interpolateRdBu`, value_range: [null, 1] })
    change_value(doc_query<HTMLInputElement>(`input[aria-label="Color range maximum"]`), ``)
    expect(layer_scale()).toStrictEqual({ scheme: `interpolateRdBu`, value_range: undefined })
    expect(
      [
        ...document.querySelectorAll<HTMLInputElement>(`input[aria-label^="Color range "]`),
      ].every((input) => input.value === ``),
    ).toBe(true)
  })

  // the isovalue reads in the volume's own unit; a dimensionless or unit-less volume shows none
  test.each([
    [`e/A^3`, `Isovalue (e/A^3)`],
    [`a.u.`, `Isovalue (a.u.)`],
    [``, `Isovalue`],
    [null, `Isovalue`],
  ])(`isovalue label for units %j reads %s`, (units, expected) => {
    mount_layers([make_layer(`0`)], { volumes: [make_volume({ units })] })
    const label = find_label(`Isovalue`)
    expect(label?.querySelector(`span`)?.textContent?.replaceAll(/\s+/g, ` `).trim()).toBe(
      expected,
    )
  })

  test(`display range inputs materialize, update, and reset; hidden when non-periodic`, () => {
    mount_controls({ volumes: [make_volume({ periodic: false })] })
    expect(document.querySelector(`.display-range`)).toBeNull()

    document.body.innerHTML = ``
    const props = mount_controls({ volumes: two_volumes() })
    const inputs = document.querySelectorAll<HTMLInputElement>(
      `.display-range .range-axis input`,
    )
    expect(Array.from(inputs, (input) => input.getAttribute(`aria-label`))).toStrictEqual(
      [`a`, `b`, `c`].flatMap((axis) => [`${axis} min`, `${axis} max`]),
    )

    change_value(inputs[1], `2.15`) // a max
    expect(props.settings.display_range).toStrictEqual([
      [0, 2.15],
      [0, 1],
      [0, 1],
    ])

    change_value(inputs[0], `-0.15`) // a min
    expect(props.settings.display_range?.[0]).toStrictEqual([-0.15, 2.15])

    click_button(`Reset display range`)
    expect(props.settings.display_range).toBeUndefined()
  })

  test.each([
    { volumes: two_volumes(), warning: false },
    {
      volumes: [
        make_volume({ label: `geo` }),
        make_volume_fixture(make_grid(3, 3, 3, 1), { id: `1`, label: `color` }),
      ],
      warning: true,
    },
  ])(`compat warning=$warning for volume grids`, ({ volumes, warning }) => {
    mount_colored({}, volumes)
    expect(Boolean(document.querySelector(`.compat-warning`))).toBe(warning)
  })

  test(`remove-volume preserves the selected field ID across reordering`, () => {
    const props = mount_layers([make_layer(`0`), make_layer(`1`)], { active_volume_id: `1` })
    props.volumes = props.volumes.toReversed().map((volume) => ({ ...volume }))
    flushSync()
    expect(props.active_volume_id).toBe(`1`)
    expect(props.settings.layers.map(({ volume_id }) => volume_id)).toStrictEqual([`0`, `1`])
    click_button(`Remove volume density.cube`)
    expect(props.active_volume_id).toBe(`1`) // still points at esp.cube
    expect(props.volumes.map((vol) => vol.label)).toStrictEqual([`esp.cube`])
  })

  test.each([
    {
      desc: `colormap select updates the layer's scheme`,
      layer: { color_volume_id: `1`, color_scale: { type: `log`, value_range: [1, 9] } },
      act: () => change_color_scale(`Turbo`),
      // the scale type and range survive a scheme change
      expected: {
        color_scale: { scheme: `interpolateTurbo`, type: `log`, value_range: [1, 9] },
      },
      reset_visible: true,
    },
    {
      desc: `picking "None (solid)" clears color source, colormap, and range`,
      layer: {
        color_volume_id: `1`,
        color_scale: { scheme: `interpolateRdBu`, value_range: [-1, 1] },
      },
      act: () => change_value(find_select_with_option(`None (solid)`), `-1`),
      expected: { color_volume_id: undefined, color_scale: undefined },
      reset_visible: false,
    },
    {
      desc: `reset button restores auto colormap and clears explicit range`,
      layer: {
        color_volume_id: `1`,
        color_scale: { scheme: `interpolateTurbo`, value_range: [-9, 9] },
      },
      act: () => {
        const reset_button = document.querySelector<HTMLButtonElement>(
          `button[aria-label="Reset colormap + range to auto-fit"]`,
        )
        expect(reset_button?.querySelector(`svg`)).not.toBeNull()
        reset_button?.click()
        flushSync()
      },
      // colormap auto-resets to Viridis for all-positive data
      expected: { color_scale: `interpolateViridis` },
      reset_visible: false,
    },
    {
      desc: `editing one bound of an auto range leaves the other auto`,
      layer: { color_volume_id: `1`, color_scale: `interpolateViridis` },
      act: edit_min_bound,
      // the untouched max keeps fitting the surface, not the volume's data_range [1, 8]
      expected: { color_scale: { scheme: `interpolateViridis`, value_range: [2.5, null] } },
      reset_visible: true,
    },
    // a config without scheme means the iso default (Viridis): no reset offered while
    // untouched, and edits write that scheme
    {
      desc: `a scheme-less color_scale reads as the default colormap`,
      layer: { color_volume_id: `1`, color_scale: { type: `log` } },
      act: () => {},
      expected: { color_scale: { type: `log` } },
      reset_visible: false,
    },
    {
      desc: `editing a bound of a scheme-less color_scale keeps the default colormap`,
      layer: { color_volume_id: `1`, color_scale: { type: `log` } },
      act: edit_min_bound,
      expected: { color_scale: { type: `log`, value_range: [2.5, null] } },
      reset_visible: true,
    },
    {
      desc: `visibility checkbox toggles layer.visible`,
      layer: {},
      act: () => {
        const checkbox = doc_query(`.layer-row input[aria-label="Show surface"]`)
        checkbox.dispatchEvent(new Event(`change`, { bubbles: true }))
        flushSync()
      },
      expected: { visible: false },
      reset_visible: false,
    },
  ])(`$desc`, ({ layer, act, expected, reset_visible }) => {
    const props = mount_layers([make_layer(`0`, layer as Partial<IsosurfaceLayer>)])
    act()
    expect(props.settings.layers[0]).toMatchObject(expected)
    expect(
      Boolean(
        document.querySelector(`button[aria-label="Reset colormap + range to auto-fit"]`),
      ),
    ).toBe(reset_visible)
  })
})
