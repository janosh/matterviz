import FermiSurfaceControls from '#lib/fermi-surface/FermiSurfaceControls.svelte'
import type { ColorProperty, FermiSurfaceData } from '#lib/fermi-surface/types.ts'
import { to_color_scale_config } from '#lib/plot/core/scales.ts'
import { type ComponentProps, mount, tick, unmount } from 'svelte'
import { describe, expect, onTestFinished, test } from 'vite-plus/test'
import {
  bind_props,
  doc_query,
  option_texts,
  reset_section,
  set_input,
  set_select,
} from '../setup.ts'
import { make_fermi_isosurface, make_fermi_surface } from '../test-fixtures.ts'
import { make_band_grid, make_band_grid_data } from './band-grid.ts'

// One single-vertex sheet per band, optionally carrying a per-vertex property
const make_fermi_data = (band_indices = [0, 1], with_properties = false): FermiSurfaceData =>
  make_fermi_surface(
    band_indices.map((band_index) =>
      make_fermi_isosurface([[0, 0, 0]], [], {
        band_index,
        ...(with_properties && { properties: { Property: new Float32Array(1) } }),
      }),
    ),
  )

const render_controls = async (state: ComponentProps<typeof FermiSurfaceControls>) => {
  const component = mount(FermiSurfaceControls, {
    target: document.body,
    props: bind_props({ controls_open: true }, state),
  })
  onTestFinished(() => unmount(component))
  await tick()
}
// the "Color by" select, the pane's first
const color_by = () => doc_query<HTMLSelectElement>(`.fermi-controls select`)

describe(`FermiSurfaceControls`, () => {
  // energies -3.5 to 3.5: the slider spans 10% of that 7 to either side of E_F, in 0.01 steps,
  // and labels read the grid's own unit, saying so when a format named none
  test.each([
    [false, `eV`, `eV`],
    [true, `eV`, `eV`],
    [true, `Ry`, `Ry`],
    [true, null, `unknown unit`],
  ] as const)(
    `chemical-potential controls require a band grid: %s (%s)`,
    async (has_grid, energy_unit, unit_text) => {
      const grid = make_band_grid([2, 2, 2], (ix, iy, iz) => 4 * ix + 2 * iy + iz - 3.5)
      const band_data = make_band_grid_data([[grid]], { energy_unit })
      const state = {
        mu: 0,
        fermi_data: { ...make_fermi_data(), energy_unit },
        band_data: has_grid ? band_data : undefined,
      }
      await render_controls(state)
      const mu_label = [...document.querySelectorAll(`label`)].find((label) =>
        label.textContent?.includes(`μ offset`),
      )
      expect(document.querySelector(`small`)?.innerHTML).toMatch(
        new RegExp(`^E<sub[^>]*>F</sub> = 0 ${unit_text}$`),
      )
      expect(Boolean(mu_label)).toBe(has_grid)
      if (mu_label) {
        expect(mu_label.querySelector(`span`)?.textContent).toBe(`μ offset (${unit_text})`)
        const [offset, slider] = mu_label.querySelectorAll(`input`)
        const { min, max, step } = slider
        expect([min, max, step, offset.step]).toStrictEqual([`-0.7`, `0.7`, `0.01`, `0.01`])
        set_input(offset, `0.25`)
        expect(state.mu).toBe(0.25)
      }
    },
  )

  test.each<{
    name: string
    band_indices?: number[]
    selected_bands?: number[]
    color_property: ColorProperty
    expected_bands?: number[]
  }>([
    {
      name: `initializes bands and shows band coloring for an unavailable property`,
      color_property: `property`,
      expected_bands: [0, 1],
    },
    {
      name: `preserves selected bands and band coloring`,
      selected_bands: [1],
      color_property: `band`,
      expected_bands: [1],
    },
    { name: `does not select unavailable bands`, band_indices: [], color_property: `band` },
  ])(`$name`, async ({ band_indices, selected_bands, color_property, expected_bands }) => {
    const state = { selected_bands, color_property, fermi_data: make_fermi_data(band_indices) }
    await render_controls(state)
    expect(state.selected_bands).toStrictEqual(expected_bands)
    // the choice is kept for data that has a property, the select shows what is drawn
    expect([state.color_property, color_by().value]).toStrictEqual([color_property, `band`])
    if (selected_bands === undefined && expected_bands?.length) {
      expect(document.querySelector(`button[aria-label="Reset bands to defaults"]`)).toBeNull()
    }
  })

  // Several named properties get a selector; switching property or data drops a fixed range
  test(`selects among named properties and resets the fixed colour range`, async () => {
    const named = (names: string[]) => {
      const properties = Object.fromEntries(names.map((name) => [name, new Float32Array(1)]))
      return make_fermi_surface([make_fermi_isosurface([[0, 0, 0]], [], { properties })])
    }
    const state = $state<ComponentProps<typeof FermiSurfaceControls>>({
      fermi_data: named([`λ`, `Δ`]),
      color_property: `property`,
      property_name: undefined,
      color_scale: { scheme: `interpolateMagma`, value_range: [0, 2] },
      fitted_value_range: [0.1, 0.9],
      custom_property_label: `v<sub>F</sub>`, // the unnamed property's, HTML in the colour bar
    })
    const fixed_range = () =>
      to_color_scale_config(state.color_scale ?? `interpolateViridis`).value_range
    await render_controls(state)
    // a range passed with no property survives init
    expect([state.property_name, fixed_range()]).toStrictEqual([`λ`, [0, 2]])
    const select_css = `select[aria-label="Fermi surface coloring property"]`
    const select = doc_query<HTMLSelectElement>(select_css)
    expect(Array.from(select.options, (option) => option.value)).toStrictEqual([`λ`, `Δ`])
    const [min_input, max_input] = document.querySelectorAll<HTMLInputElement>(
      `input[aria-label^="Color range"]`,
    )
    expect([min_input.value, max_input.value]).toStrictEqual([`0`, `2`])
    set_input(max_input, `5`)
    // edits keep the scheme
    expect(state.color_scale).toStrictEqual({
      scheme: `interpolateMagma`,
      value_range: [0, 5],
    })
    // a partial entry (`-` on the way to `-3`) reads as `` with badInput: the range stays
    Object.defineProperty(min_input, `validity`, {
      value: { badInput: true },
      configurable: true,
    })
    set_input(min_input, ``)
    expect(fixed_range()).toStrictEqual([0, 5])
    Reflect.deleteProperty(min_input, `validity`)
    // an emptied end fits the data again, the other end staying pinned; both auto drop it
    set_input(max_input, ``)
    expect(fixed_range()).toStrictEqual([0, null])
    await tick()
    expect([max_input.value, max_input.placeholder]).toStrictEqual([``, `0.9`])
    set_input(min_input, ``)
    expect(fixed_range()).toBeUndefined()
    // one typed end pins only itself: the other stays auto rather than storing its resolved
    // value, which past the pin extends away by the data span (max 0.05 below the fit [0.1,
    // 0.9] resolves the min to 0.05 - 0.8 = -0.75, shown as its placeholder)
    set_input(max_input, `0.05`)
    expect(fixed_range()).toStrictEqual([null, 0.05])
    await tick()
    expect([min_input.value, min_input.placeholder]).toStrictEqual([``, `−0.75`]) // U+2212 minus
    set_input(min_input, `-1`)
    expect(fixed_range()).toStrictEqual([-1, 0.05])
    state.color_scale = { value_range: [0, 2] }
    set_select(select, `Δ`)
    await tick()
    expect([state.property_name, fixed_range()]).toStrictEqual([`Δ`, undefined])
    state.color_scale = { value_range: [0, 2] }
    state.fermi_data = named([`v`]) // Δ gone: first property, fitted range, no selector
    await tick()
    expect([state.property_name, fixed_range()]).toStrictEqual([`v`, undefined])
    expect(document.querySelector(select_css)).toBeNull()
    // options are plain text: the unnamed property's HTML label reads vF
    state.fermi_data = named([`Property`, `Δ`])
    await tick()
    expect(option_texts(doc_query<HTMLSelectElement>(select_css))).toStrictEqual([`vF`, `Δ`])
    state.fermi_data = named([`Property`]) // a lone property names the Color by option
    await tick()
    expect(option_texts(color_by())).toStrictEqual([`Band`, `Spin`, `vF`])
  })

  // a property the data lacks drops its fixed range already at init, keeping the scheme
  test(`drops a stale property's fixed range on mount`, async () => {
    const properties = { λ: new Float32Array(1) }
    const state = $state<ComponentProps<typeof FermiSurfaceControls>>({
      fermi_data: make_fermi_surface([make_fermi_isosurface([[0, 0, 0]], [], { properties })]),
      color_property: `property`,
      property_name: `gone`,
      color_scale: { scheme: `interpolateMagma`, value_range: [0, 2] },
    })
    await render_controls(state)
    expect([state.property_name, state.color_scale]).toStrictEqual([
      `λ`,
      { scheme: `interpolateMagma`, value_range: undefined },
    ])
  })

  test(`resets authored appearance and bands against the current dataset`, async () => {
    const state = $state<ComponentProps<typeof FermiSurfaceControls>>({
      fermi_data: make_fermi_data([0, 1], true),
      selected_bands: [1],
      color_property: undefined,
      color_scale: `interpolateViridis`,
    })
    await render_controls(state)
    // data with a property opens coloured by it, which is no change to reset
    const reset_css = `button[aria-label="Reset appearance to defaults"]`
    expect([color_by().value, document.querySelector(reset_css)]).toStrictEqual([
      `property`,
      null,
    ])
    set_select(color_by(), `band`)
    state.color_scale = `interpolatePlasma`
    await tick()
    expect(state.color_property).toBe(`band`)
    // a reset returns the colouring to following the data
    await reset_section(`appearance`)
    expect([state.color_property, state.color_scale]).toStrictEqual([
      undefined,
      `interpolateViridis`,
    ])
    expect(color_by().value).toBe(`property`)
    await reset_section(`bands`)
    expect(state.selected_bands).toStrictEqual([0, 1])
    state.fermi_data = make_fermi_data([3, 4, 5])
    await tick()
    expect(state.selected_bands).toStrictEqual([3, 4, 5])
    expect(document.querySelector(`button[aria-label="Reset bands to defaults"]`)).toBeNull()
    state.selected_bands = [4]
    await tick()
    await reset_section(`bands`)
    expect(state.selected_bands).toStrictEqual([3, 4, 5])
    // a mu change that adds or drops crossing bands keeps the bands switched off hidden
    state.selected_bands = [3, 5]
    state.fermi_data = make_fermi_data([3, 4, 5, 6])
    await tick()
    expect(state.selected_bands).toStrictEqual([3, 5, 6])
    state.fermi_data = make_fermi_data([4, 5, 6])
    await tick()
    expect(state.selected_bands).toStrictEqual([5, 6])
    // band 4, switched off, stops crossing and crosses again: it stays off (a hover preview
    // sweeping mu does this on every pointer move)
    state.fermi_data = make_fermi_data([5, 6])
    await tick()
    state.fermi_data = make_fermi_data([4, 5, 6])
    await tick()
    expect(state.selected_bands).toStrictEqual([5, 6])
    await reset_section(`bands`) // reset forgets the hidden bands
    expect(state.selected_bands).toStrictEqual([4, 5, 6])
    // a parent re-showing band 4 while it does not cross (ElectronicStructure ending an
    // isolation) shows it once it crosses again
    // oxfmt-ignore
    for (const bands of [[5, 6], [4, 5, 6]]) {
      state.selected_bands = bands
      state.fermi_data = make_fermi_data(bands)
      await tick()
    }
    expect(state.selected_bands).toStrictEqual([4, 5, 6])
  })
})
