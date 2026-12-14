import Dos from '#lib/spectral/Dos.svelte'
import type { Vec2 } from '#lib/math.ts'
import type { PymatgenCompleteDos } from '#lib/spectral/helpers.ts'
import {
  extract_pdos,
  extract_spin_channels,
  format_dos_tooltip,
  normalize_dos,
  validate_sigma_range,
} from '#lib/spectral/helpers.ts'
import type {
  ElectronicDos,
  FrequencyUnit,
  NormalizationMode,
  PhononDos,
} from '#lib/spectral/types.ts'
import { type ComponentProps, createRawSnippet, mount, tick } from 'svelte'
import { describe, expect, it, vi } from 'vite-plus/test'
import {
  bind_props,
  clip_rect,
  doc_query,
  expect_plot_controls,
  fire,
  mount_sized,
  plot_svg,
  reset_section,
  translate_of,
} from '../setup.ts'
import { convert_frequencies } from '#lib/spectral/frequency-units.ts'
import type { Sides } from '#lib/plot/core/layout.ts'

// Test fixtures
const phonon_dos: PhononDos = {
  type: `phonon`,
  frequencies: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  densities: [0, 0.1, 0.3, 0.5, 0.8, 1.0, 0.8, 0.5, 0.3, 0.1, 0],
}

const electronic_dos: ElectronicDos = {
  type: `electronic`,
  energy_unit: `eV`,
  energies: [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5],
  densities: [0.1, 0.2, 0.4, 0.6, 0.8, 1.0, 0.8, 0.6, 0.4, 0.2, 0.1],
  efermi: 0,
}

const spin_polarized_dos: ElectronicDos = {
  type: `electronic`,
  energy_unit: `eV`,
  energies: [-3, -2, -1, 0, 1, 2, 3],
  densities: [0.2, 0.4, 0.6, 1.0, 0.6, 0.4, 0.2],
  spin_down_densities: [0.15, 0.35, 0.55, 0.9, 0.55, 0.35, 0.15],
  spin_polarized: true,
  efermi: 0,
}

const projected_dos = (densities: PymatgenCompleteDos[`densities`]) => ({
  energies: [-5, -2.5, 0, 2.5, 5],
  densities,
  efermi: 0,
})
const pymatgen_complete_dos: PymatgenCompleteDos = {
  ...projected_dos({ '1': [0.1, 0.4, 1.0, 0.4, 0.1], '-1': [0.08, 0.35, 0.9, 0.35, 0.08] }),
  atom_dos: {
    Fe: projected_dos({
      '1': [0.05, 0.3, 0.8, 0.3, 0.05],
      '-1': [0.04, 0.25, 0.7, 0.25, 0.04],
    }),
    O: projected_dos({ '1': [0.05, 0.1, 0.2, 0.1, 0.05], '-1': [0.04, 0.1, 0.2, 0.1, 0.04] }),
  },
  spd_dos: {
    s: projected_dos([0.02, 0.05, 0.1, 0.05, 0.02]),
    p: projected_dos([0.03, 0.1, 0.3, 0.1, 0.03]),
    d: projected_dos([0.05, 0.25, 0.6, 0.25, 0.05]),
  },
}

const mount_plot = (props: Partial<ComponentProps<typeof Dos>>) =>
  mount_sized(Dos, props, { selector: `.scatter` })

describe(`Dos component`, () => {
  // the default labels name the particle, the density axis following the orientation; beside
  // the bands (horizontal) the electron DOS's x title breaks before its unit (its lines: the
  // y titles may wrap to fit the test plot's height). Normalizing changes the density's unit.
  // oxfmt-ignore
  it.each([
    [`phonon`, `vertical`, null, [`Phonon frequency (THz)`], `Phonon DOS`],
    [`phonon`, `horizontal`, null, [`Phonon DOS`], `Phonon frequency (THz)`],
    [`electronic`, `vertical`, null, [`Electron energy (eV)`], `Electron DOS (states/eV)`],
    [`electronic`, `horizontal`, null, [`Electron DOS`, `(states/eV)`], `Electron energy (eV)`],
    [`electronic`, `vertical`, `max`, [`Electron energy (eV)`], `Electron DOS`],
    [`electronic`, `horizontal`, `integral`, [`Electron DOS`, `(1/eV)`], `Electron energy (eV)`],
    [`phonon`, `vertical`, `sum`, [`Phonon frequency (THz)`], `Phonon DOS`],
  ] as const)(`default axis labels (%s, %s, normalize %s)`, async (type, orientation, normalize, x_lines, y_label) => {
    const doses = { '': type === `phonon` ? phonon_dos : electronic_dos }
    const plot = await mount_plot({ doses, orientation, normalize })
    const lines_of = (axis: string) =>
      [...plot.querySelectorAll(`.${axis}-axis text.axis-label > tspan`)].map((line) =>
        line.textContent?.trim(),
      )
    expect([lines_of(`x`), lines_of(`y`).join(` `)]).toEqual([x_lines, y_label])
  })

  // with several DOS the tooltip titles the hovered one with its label's HTML, as the legend
  it(`tooltip titles the hovered DOS with its HTML label`, async () => {
    const tooltip_point = { x: 1, y: 0.1, series_idx: 0, point_idx: 1 }
    // `hovered` is no Dos option but reaches the plot through its rest props
    const props = {
      doses: { 'A<sub>1</sub>': phonon_dos, B: phonon_dos },
      hover_config: { shared: false },
      tooltip_point,
      hovered: true,
    }
    const plot = await mount_plot(props)
    expect(plot.querySelector(`.plot-tooltip strong sub`)?.textContent).toBe(`1`)
  })

  // lines are named by the axes a point is plotted on, or their defaults where a label is blanked
  it.each<[string, Partial<ComponentProps<typeof Dos>>, number, string]>([
    [
      `an α²F curve by its own axis`,
      {
        doses: { A: phonon_dos },
        a2f: { 'α²F': phonon_dos },
        hover_config: { shared: false },
      },
      1,
      `α²F(ω): 0.1Phonon frequency: 1 THz`,
    ],
    [
      `an α²F curve beside the bands by its own axis too`,
      {
        doses: { A: phonon_dos },
        a2f: { 'α²F': phonon_dos },
        orientation: `horizontal`,
        hover_config: { shared: false },
      },
      1,
      `Phonon frequency: 1 THzα²F(ω): 0.1`,
    ],
    [
      `shared densities in their unit under a blanked axis label`,
      {
        doses: { A: electronic_dos, B: electronic_dos },
        y_axis: { label: `` },
        hover_config: { shared: true },
      },
      0,
      `Electron energy: -4 eV A: 0.2 states/eV B: 0.2 states/eV`,
    ],
    [
      `them so beside the bands too`,
      {
        doses: { A: electronic_dos, B: electronic_dos },
        orientation: `horizontal`,
        x_axis: { label: `` },
        hover_config: { shared: true },
      },
      0,
      `Electron energy: -4 eV A: 0.2 states/eV B: 0.2 states/eV`,
    ],
  ])(`tooltip reads %s`, async (_name, props, series_idx, text) => {
    const tooltip_point = { x: 0, y: 0, series_idx, point_idx: 1 }
    // `hovered` and `tooltip_point` reach the plot through Dos' rest props
    const plot = await mount_plot({ ...props, tooltip_point, hovered: true } as ComponentProps<
      typeof Dos
    >)
    expect(
      plot.querySelector(`.plot-tooltip`)?.textContent.replaceAll(/\s+/g, ` `).trim(),
    ).toBe(text)
  })

  // the frequency is on y in a side-by-side panel, whose axis label the bands panel blanks
  // A lone DOS has nothing to share its hover with and reads as hovered alone, its frequency
  // marked when asked to. Two share by default, unless a tooltip snippet replaces theirs.
  it.each([
    [`a lone DOS`, undefined, { A: phonon_dos }, false, false],
    [`a lone DOS asked to share`, true, { A: phonon_dos }, false, true],
    [`two DOS`, undefined, { A: phonon_dos, B: phonon_dos }, false, true],
    [
      `two DOS under a custom tooltip`,
      undefined,
      { A: phonon_dos, B: phonon_dos },
      true,
      false,
    ],
    [`two DOS under one asked to share`, `x`, { A: phonon_dos, B: phonon_dos }, true, true],
  ] as const)(
    `%s (shared: %s) draws its guide`,
    async (_name, shared, doses, custom, guided) => {
      const tooltip_point = { x: 0, y: 0, series_idx: 0, point_idx: 1 }
      const tooltip = createRawSnippet<[{ shared?: { points: unknown[] } }]>((info) => ({
        render: () => `<span>${info().shared?.points.length ?? `alone`}</span>`,
      }))
      // `hovered` and `tooltip_point` reach the plot through Dos' rest props
      const props = { doses, hover_config: { shared }, tooltip_point, hovered: true }
      const plot = await mount_plot({
        ...props,
        ...(custom && { tooltip }),
      } as ComponentProps<typeof Dos>)
      const text = plot
        .querySelector(`.plot-tooltip`)
        ?.textContent.replaceAll(/\s+/g, ` `)
        .trim()
      if (custom) expect(text).toBe(guided ? `2` : `alone`)
      else if (Object.keys(doses).length === 1)
        expect(text).toBe(`Phonon DOS: 0.1Phonon frequency: 1 THz`)
      else expect(text).toBe(`Phonon frequency: 1 THz A: 0.1 B: 0.1`)
      expect(plot.querySelector(`.shared-hover line`) !== null).toBe(guided)
    },
  )

  // Shared by default with several curves. B on a grid shifted by 0.25 THz is read off its
  // curve at the hovered frequency (drawn
  // along x in either layout, so the two curves differ between its samples). Below its first
  // sample that one stands for it, saying where it is from in the header's unit.
  it.each([
    [`vertical`, 1, {}, `Phonon frequency: 1 THz A1: 0.1 B: ≈ 0.13`],
    [`horizontal`, 1, { y_axis: { label: `` } }, `Phonon frequency: 1 THz A1: 0.1 B: ≈ 0.14`],
    [`vertical`, 0, {}, `Phonon frequency: 0 THz A1: 0 B: 0 at 0.25 THz`],
    [
      `horizontal`,
      0,
      { y_axis: { label: `` } },
      `Phonon frequency: 0 THz A1: 0 B: 0 at 0.25 THz`,
    ],
  ] as const)(
    `shared %s hover of point %i lists every DOS at the hovered frequency`,
    async (orientation, point_idx, axes, text) => {
      const double = {
        ...phonon_dos,
        frequencies: phonon_dos.frequencies.map((freq) => freq + 0.25),
        densities: phonon_dos.densities.map((dens) => 2 * dens),
      }
      // `hovered` and `tooltip_point` reach the plot through Dos' rest props
      const props = {
        doses: { 'A<sub>1</sub>': phonon_dos, B: double },
        orientation,
        ...axes,
        tooltip_point: { x: 0, y: 0, series_idx: 0, point_idx },
        hovered: true,
      }
      const plot = await mount_plot(props)
      expect(
        plot.querySelector(`.plot-tooltip`)?.textContent.replaceAll(/\s+/g, ` `).trim(),
      ).toBe(text)
      const guide = plot.querySelector(`.shared-hover line`)
      const [across, along] = orientation === `horizontal` ? [`x`, `y`] : [`y`, `x`]
      expect(guide?.getAttribute(`${along}1`)).toBe(guide?.getAttribute(`${along}2`))
      expect(guide?.getAttribute(`${across}1`)).not.toBe(guide?.getAttribute(`${across}2`))
    },
  )

  // A pinned top/bottom padding (BandsAndDos' shared one) stays as given, but resolved_padding
  // raises it to what the axes along it need, for the host to share: tick row 16 + gap 20 +
  // the title's lines past their first's centre (+10 per line of 20) + edge air 4, i.e. 50 for
  // α²F's one-line x2 title along the top, 70 for the electron DOS's two-line x title. On the
  // right, α²F's y2 ticks keep clear of the controls row instead (24 + 16).
  const a2f = {
    'α²F': { ...phonon_dos, densities: phonon_dos.densities.map((val) => val / 3) },
  }
  const pin = { t: 20, b: 50 }
  // oxfmt-ignore
  it.each<[string, Partial<ComponentProps<typeof Dos>>, Partial<Sides>]>([
    [`α²F along the top`, { a2f, orientation: `horizontal`, padding: pin }, { t: 50, b: 50 }],
    [`α²F on the right`, { a2f, orientation: `vertical`, padding: pin }, { t: 40, b: 50 }],
    [`no α²F`, { orientation: `horizontal`, padding: pin }, pin],
    [`a larger pin`, { a2f, orientation: `horizontal`, padding: { t: 80, b: 90 } }, { t: 80, b: 90 }],
    [`unpinned sides`, { a2f, orientation: `horizontal`, padding: { l: 15 } }, { t: 50, b: 50, l: 15 }],
    [`two-line x title`, { doses: { '': electronic_dos }, orientation: `horizontal`, padding: pin }, { t: 20, b: 70 }],
  ])(`resolved_padding fits the axes along a pinned padding: %s`, async (_desc, props, expected) => {
    const state: { resolved_padding?: Required<Sides> } = { resolved_padding: undefined }
    // no legend, whose outside placement would widen the padding too
    await mount_plot(bind_props({ doses: { '': phonon_dos }, legend: null, ...props }, state))
    await vi.waitFor(() => expect(state.resolved_padding).toMatchObject(expected))
  })

  // One line series per DOS per drawn spin channel: spin-polarized inputs default to
  // `mirror`, `up_only`/`down_only` keep one channel, pDOS draws one per kept atom/orbital
  type RenderCase = [string, ComponentProps<typeof Dos>, number]
  // oxfmt-ignore
  it.each<RenderCase>([
    [`phonon DOS`, { doses: { '': phonon_dos } }, 1],
    [`hidden up channel`, { doses: { sample: electronic_dos }, hidden_series: [JSON.stringify([`sample`, `up`])] }, 0],
    [`hidden up channel with spin splitting`,
      { doses: { sample: spin_polarized_dos }, hidden_series: [JSON.stringify([`sample`, `up`])] }, 1],
    [`electronic DOS`, { doses: { '': electronic_dos } }, 1],
    [`DOS labels may match field names`, { doses: { densities: phonon_dos, energies: phonon_dos } }, 2],
    [`stacked DOS`, { doses: { 'DOS 1': phonon_dos, 'DOS 2': phonon_dos }, stack: true }, 2],
    [`horizontal orientation`, { doses: { '': phonon_dos }, orientation: `horizontal` }, 1],
    ...([`mirror`, `up_only`, `down_only`] as const).map((spin_mode): RenderCase =>
      [`${spin_mode} spin mode`, { doses: { '': spin_polarized_dos }, spin_mode }, spin_mode === `mirror` ? 2 : 1]),
    [`atom pDOS`, { doses: extract_pdos(pymatgen_complete_dos, `atom`) ?? {} }, 4],
    [`orbital pDOS`, { doses: extract_pdos(pymatgen_complete_dos, `orbital`) ?? {} }, 3],
    [`filtered pDOS`, { doses: extract_pdos(pymatgen_complete_dos, `atom`, [`Fe`]) ?? {} }, 2],
  ])(`renders %s`, async (_desc, props, n_lines) => {
    const plot = await mount_plot(props) // throws without a .scatter
    expect(plot.querySelectorAll(`svg path[fill="none"]`)).toHaveLength(n_lines)
  })

  // `cm-1`/`cm⁻¹` are the spellings found in the wild; they must map to cm^-1 at the prop
  // boundary instead of throwing inside convert_frequencies
  it.each([`cm^-1`, `cm-1`, `cm⁻¹`])(`labels the phonon axis in %s as cm⁻¹`, async (units) => {
    const plot = await mount_plot({
      doses: { '': phonon_dos },
      units: units as FrequencyUnit,
      show_controls: true,
      show_units_control: true,
      controls_open: true,
      normalize: `max`,
      show_normalize_control: true,
      sigma: 0.5,
      sigma_range: [0, 2],
    })
    expect(plot.querySelectorAll(`svg path[fill="none"]`)).toHaveLength(1)
    expect(document.body.textContent).toContain(`Phonon frequency (cm−1)`)
    const select = doc_query<HTMLSelectElement>(`#dos-units`)
    expect(select.value).toBe(`cm^-1`)
    // the σ slider steps in 1/100ths of sigma_range
    expect(doc_query<HTMLInputElement>(`#dos-sigma`).step).toBe(`0.02`)
    // picking an option writes the canonical unit back to `units` (the handler is delegated, so
    // the synthetic change event must bubble like a real one)
    select.value = `meV`
    await fire(select, new Event(`change`, { bubbles: true }))
    expect(document.body.textContent).toContain(`Phonon frequency (meV)`)
    for (const section of [`dos`, `smearing`]) await reset_section(section)
    expect(select.value).toBe(`THz`)
  })

  it.each([`THz`, `cm^-1`, `meV`] as const)(
    `draws a THz reference line and shows a THz sigma in %s`,
    async (units) => {
      const to_unit = (value: number) => convert_frequencies([value], units)[0]
      const plot = await mount_plot({
        doses: { '': phonon_dos },
        units,
        reference_frequency: 5,
        sigma: 0.5,
        sigma_range: [0, 2],
        x_axis: { range: [0, to_unit(10)] },
        show_controls: true,
        controls_open: true,
      })
      const line = plot.querySelector(`line[stroke*="--dos-reference-line-color"]`)
      const { x: clip_x, width: clip_width } = clip_rect(plot)
      expect((Number(line?.getAttribute(`x1`)) - clip_x) / clip_width).toBeCloseTo(0.5, 2)
      const sigma_text = document.querySelector(`.sigma-value`)?.textContent ?? ``
      expect(Number(sigma_text) / to_unit(0.5)).toBeCloseTo(1, 2)
    },
  )

  // Dos forwards undefined to ScatterPlot's auto rule; explicit booleans still win.
  // oxfmt-ignore
  it.each([
    [`auto hides one`, false, undefined, false],
    [`auto shows two`, true, undefined, true],
    [`true shows one`, false, true, true],
    [`false hides two`, true, false, false],
  ] as const)(`legend visibility: %s`, async (_desc, multi, show_legend, expected) => {
    const plot = await mount_plot({
      doses: multi ? { A: phonon_dos, B: phonon_dos } : { "": phonon_dos },
      show_legend,
      show_controls: false,
      display: { x_grid: false, y_grid: false },
    })
    expect(Boolean(plot.querySelector(`.legend`))).toBe(expected)
    for (const axis_tick of plot.querySelectorAll(`.tick`)) {
      expect(axis_tick.querySelectorAll(`line`)).toHaveLength(1)
    }
  })

  // Density decides, not the grid. On a -1…10 THz grid a tallest peak at -0.8 THz is an
  // imaginary mode (as a Bands plot of the same mode shows down to -1.2 THz) the axis keeps,
  // while a negligible tail is a grid reaching below 0 (as phonopy's do) that clamps although
  // 1.1% of |frequency| is negative
  it.each([
    [`an imaginary-mode peak below -0.5 THz`, 2, 1 / 11],
    [`a negligible tail below -0.5 THz`, 1e-6, 0],
  ])(`frequency axis with %s starts at the right place`, async (_label, peak, zero_at) => {
    const frequencies = Array.from({ length: 111 }, (_, idx) => -1 + idx / 10)
    const densities = frequencies.map(
      (freq) =>
        peak * Math.exp(-(((freq + 0.8) / 0.15) ** 2)) + Math.exp(-(((freq - 8) / 4) ** 2)),
    )
    const plot = await mount_plot({
      doses: { '': { type: `phonon`, frequencies, densities } },
    })
    // relative position of the 0 THz tick: 1/11 of the way along [-1, 10], 0 if clamped
    const zero_tick = [...plot.querySelectorAll(`.x-axis .tick`)].find(
      (element) => element.textContent?.trim() === `0`,
    )
    const { x: clip_x, width: clip_width } = clip_rect(plot)
    expect((translate_of(zero_tick).x - clip_x) / clip_width).toBeCloseTo(zero_at, 3)
  })

  // both axes carry Dos' own ranges (density from zero, the padded frequency range), which
  // differ from ScatterPlot's nice()-rounded auto ranges a reset would otherwise fall back to
  it(`returns both axes to their pinned ranges after a double-click view reset`, async () => {
    // extents nice() would round (9.3 -> 10, 0.87 -> 0.9 or 1)
    const doses: PhononDos = {
      ...phonon_dos,
      frequencies: phonon_dos.frequencies.map((freq) => freq * 0.93),
      densities: phonon_dos.densities.map((density) => density * 0.87),
    }
    const plot = await mount_plot({ doses: { '': doses } })
    const ticks = (axis: string) =>
      [...plot.querySelectorAll(`.${axis}-axis .tick text`)].map(
        ({ textContent }) => textContent,
      )
    const [x_before, y_before] = [ticks(`x`), ticks(`y`)]
    expect(x_before.length + y_before.length).toBeGreaterThan(4)
    await fire(plot_svg(plot), new MouseEvent(`dblclick`, { bubbles: true }))
    expect([ticks(`x`), ticks(`y`)]).toEqual([x_before, y_before])
  })

  it(`forwards flat control props and controls_open binding`, async () => {
    expect.hasAssertions()
    const controls_state = { controls_open: true }
    const plot = await mount_plot(
      bind_props(
        {
          doses: { '': phonon_dos },
          controls_toggle_props: { 'data-testid': `dos-toggle` },
          controls_pane_props: { 'data-testid': `dos-pane`, style: `min-width: 20rem` },
        },
        controls_state,
      ),
    )
    expect(plot.querySelector(`[data-testid="dos-pane"]`)?.getAttribute(`style`)).toContain(
      `min-width: 20rem`,
    )
    await expect_plot_controls(plot, controls_state, `dos`)
  })

  it(`shows EmptyState for an empty canonical collection`, () => {
    mount(Dos, { target: document.body, props: { doses: {} } })
    expect(document.querySelector(`.empty-state`)).toBeInstanceOf(HTMLElement)
  })

  // The density axis spans the drawn densities: both spins of a split DOS share one divisor (up
  // peak 2, down 1 keep 2:1), mirror spin-down stacks too, phonon densities are per shown unit
  const split: ElectronicDos = {
    type: `electronic`,
    energy_unit: `eV`,
    energies: [-1, 0, 1],
    densities: [0, 2, 0],
    spin_down_densities: [0, 1, 0],
  }
  // density 1 at each of `n_points` energies one eV apart from `start`
  const flat_at = (start: number, n_points = 3): ElectronicDos => ({
    type: `electronic`,
    energy_unit: `eV`,
    energies: Array.from({ length: n_points }, (_item, idx) => start + idx),
    densities: Array(n_points).fill(1),
  })
  const phonon_in = (frequency_unit: string, frequencies: number[]) =>
    normalize_dos({ frequencies, densities: [0, 1, 0.5], frequency_unit }) as PhononDos
  it.each([
    [`max`, { doses: { '': split }, normalize: `max` }, [-0.5, 1]],
    [`mirror stack`, { doses: { A: split, B: split }, stack: true }, [-2, 4]],
    // Each neighbour carries half the centre's trapezoid weight. The smoothed peak is 1,
    // so the unsmoothed peak reaches 1 + exp(-1/2), with spin-down mirrored at half height.
    [
      `raw and smoothed spins share a divisor`,
      { doses: { A: split }, sigma: 1, normalize: `max`, show_raw: true },
      [-(1 + Math.exp(-0.5)) / 2, 1 + Math.exp(-0.5)],
    ],
    // stacked DOS add at one energy: on grids of equal length that share none, nothing adds
    [
      `stack on disjoint grids`,
      { doses: { A: flat_at(0), B: flat_at(10) }, stack: true },
      [0, 1],
    ],
    // B covers [1, 3] of A's [0, 4]: the stack is 2 high there and reaches as far as A does
    [
      `stack on grids of unequal length`,
      { doses: { A: flat_at(0, 5), B: flat_at(1) }, stack: true },
      [0, 2],
    ],
    // stored per THz: loaded and shown in cm⁻¹, the peak round-trips to 1
    [`cm^-1`, { doses: { '': phonon_in(`cm^-1`, [0, 100, 200]) }, units: `cm^-1` }, [0, 1]],
  ] as const)(`density axis spans the drawn densities: %s`, async (_desc, props, expected) => {
    const state: { view?: { y?: Vec2 } } = { view: undefined }
    await mount_plot(bind_props({ ...props }, state))
    expect(state.view?.y).toEqual(expected.map((val) => expect.closeTo(val, 12)))
  })

  it(`stacks spin-up and spin-down independently in overlay mode`, async () => {
    // each spin channel stacks on its own cumulative: 2 DOS x (up + down) = 4 areas
    const multi_spin_dos = {
      'DOS 1': spin_polarized_dos,
      'DOS 2': {
        ...spin_polarized_dos,
        densities: spin_polarized_dos.densities.map((density) => density * 0.5),
      },
    }
    await mount_plot({
      doses: multi_spin_dos,
      stack: true,
      spin_mode: `overlay`,
      controls_open: true,
    })
    const areas = () => document.querySelectorAll(`path[fill-opacity]`)
    const lines = () => document.querySelectorAll(`g[data-series-id] path[fill="none"]`)
    // Both spins of a DOS share its colour (spin-down is told apart by its dash).
    expect(areas()).toHaveLength(4)
    const fill_colors = Array.from(areas(), (path) => path.getAttribute(`fill`))
    expect(new Set(fill_colors).size).toBe(2)
    expect(lines()).toHaveLength(4)
    const raw = doc_query<HTMLInputElement>(`input[name="show_raw"]`)
    raw.click()
    await tick()
    expect(lines()).toHaveLength(8)
    expect(areas()).toHaveLength(4)
    await reset_section(`smearing`)
    expect(raw.checked).toBe(false)
    expect(lines()).toHaveLength(4)
    const reset = `button[title="Reset spin display to defaults"]`
    doc_query<HTMLButtonElement>(reset).click()
    await tick()
    expect(document.querySelector(reset)).toBeNull()
  })
})

// normalize_dos itself is covered in helpers.test.ts
describe(`extract_spin_channels`, () => {
  it.each([
    [`pymatgen numeric keys`, { '1': [1, 2], '-1': [0.5, 1] }, { up: [1, 2], down: [0.5, 1] }],
    [`Spin.up/down keys`, { 'Spin.up': [1], 'Spin.down': [2] }, { up: [1], down: [2] }],
    [`a plain array (no down channel)`, [1, 2, 3], { up: [1, 2, 3], down: null }],
  ])(`extracts from %s`, (_label, input, expected) => {
    expect(extract_spin_channels<number[]>(input)).toEqual(expected)
  })

  it.each([null, undefined, {}, { '-1': [1, 2] }, { 'Spin.down': [1] }])(
    `returns null for %j`,
    (input) => {
      expect(extract_spin_channels(input)).toBeNull()
    },
  )
})

describe(`extract_pdos`, () => {
  it.each([
    [`atom`, undefined, [`Fe`, `O`]],
    [`orbital`, undefined, [`s`, `p`, `d`]],
    [`atom`, [`Fe`], [`Fe`]],
  ] as const)(`extracts %s DOS filtered to %j`, (pdos_type, filter, expected_keys) => {
    const result = extract_pdos(pymatgen_complete_dos, pdos_type, filter && [...filter])
    expect(Object.keys(result ?? {})).toEqual(expected_keys)
  })

  it.each([{}, { atom_dos: {} }])(`returns null for missing pdos: %j`, (input) => {
    expect(extract_pdos(input, `atom`)).toBeNull()
  })
})

describe(`format_dos_tooltip`, () => {
  // The series label titles the tooltip only when several DOS are plotted; the axis that
  // carries frequency/energy is listed first whichever orientation it is on
  // rows: format_dos_tooltip args [x_formatted, y_formatted, label, is_horizontal, is_phonon,
  // x_axis_label, y_axis_label, num_series, normalize?], expected title, expected [label, value,
  // unit] lines
  // oxfmt-ignore
  type Args = [string, string, string | null, boolean, boolean, string, string, number, NormalizationMode?]
  // oxfmt-ignore
  it.each([
    [[`5.00`, `0.50`, `DOS 1`, false, true, `Frequency (THz)`, `Density`, 2], `DOS 1`, [[`Density`, `0.50`], [`Frequency`, `5.00`, `THz`]]],
    [[`0.50`, `-2.00`, null, true, false, `Density (states/(eV atom))`, `Energy (eV)`, 1], undefined, [[`Energy`, `-2.00`, `eV`], [`Density`, `0.50`, `states/(eV atom)`]]],
    // bare axis labels fall back to the default ones, which name the particle
    [[`1`, `2`, `only`, false, true, ``, ``, 1], undefined, [[`Phonon DOS`, `2`], [`Phonon frequency`, `1`, `cm<sup>−1</sup>`]]],
    [[`1`, `-2`, null, true, false, ``, ``, 1], undefined, [[`Electron energy`, `-2`, `eV`], [`Electron DOS`, `1`, `states/eV`]]],
    // normalized by the max the density has no unit, by the integral it is per eV
    [[`1`, `-2`, null, true, false, ``, ``, 1, `max`], undefined, [[`Electron energy`, `-2`, `eV`], [`Electron DOS`, `1`]]],
    [[`1`, `-2`, null, true, false, ``, ``, 1, `integral`], undefined, [[`Electron energy`, `-2`, `eV`], [`Electron DOS`, `1`, `1/eV`]]],
    // a named axis without a unit keeps the display unit
    [[`1`, `2`, null, false, true, `Frequency`, `Density`, 1], undefined, [[`Density`, `2`], [`Frequency`, `1`, `cm<sup>−1</sup>`]]],
  ] as [Args, string | undefined, [string, string, string?][]][])(`%j`, (args, title, lines) => {
    const [x_formatted, y_formatted, label, is_horizontal, is_phonon, ...rest] = args
    const [x_axis_label, y_axis_label, num_series, normalize] = rest
    // a phonon axis in its display unit, an electronic one in its DOS's energy unit
    const result = format_dos_tooltip({
      units: is_phonon ? `cm^-1` : `eV`, x_formatted, y_formatted, label, is_horizontal, is_phonon, x_axis_label, y_axis_label,
      num_series, normalize,
    })
    expect(result.title).toBe(title)
    expect(result.lines).toEqual(lines.map(([line_label, value, unit]) => ({ label: line_label, value, unit })))
  })
})

// valid ranges pass through, invalid ones (min > max, equal, non-finite) fall back to [0, 1]
// oxfmt-ignore
it.each<[Vec2, Vec2]>([
  [[0, 1], [0, 1]],
  [[-5, 5], [-5, 5]],
  [[1, 0], [0, 1]],
  [[0, 0], [0, 1]],
  [[NaN, 1], [0, 1]],
])(`validate_sigma_range(%j) returns %j`, (input, expected) => {
  expect(validate_sigma_range(input)).toEqual(expected)
})
