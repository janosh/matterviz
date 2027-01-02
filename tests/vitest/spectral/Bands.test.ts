import { plot_color } from '#lib/colors/index.ts'
import type { Matrix3x3, Vec2, Vec3 } from '#lib/math.ts'
import type { AxisRanges } from '#lib/plot/core/types.ts'
import Bands from '#lib/spectral/Bands.svelte'
import * as helpers from '#lib/spectral/helpers.ts'
import type { ModelDeviation } from '#lib/spectral/experimental.ts'
import * as crystal_analysis from '#lib/symmetry/analyze.ts'
import type { BandsSpinMode, BaseBandStructure, FrequencyUnit } from '#lib/spectral/types.ts'
import { type ComponentProps, flushSync, tick } from 'svelte'
import { fromStore, writable } from 'svelte/store'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import {
  bind_props,
  fire,
  clip_rect,
  doc_query,
  drag,
  expect_plot_controls,
  keydown,
  marker_position,
  mount_sized,
  mouse,
  plot_svg,
  reset_section,
  settle,
  shown_text,
  svg_rect,
  translate_of,
  expect_axis_titles_placed,
} from '../setup.ts'
import { cubic_matrix, init_moyo_for_tests, make_crystal } from '../test-fixtures.ts'

type BandsProps = ComponentProps<typeof Bands>
const base_band_structure: BaseBandStructure = {
  type: `phonon`,
  qpoints: [
    { label: `GAMMA`, frac_coords: [0, 0, 0] },
    { label: null, frac_coords: [0.25, 0, 0] },
    { label: null, frac_coords: [0.5, 0, 0] },
    { label: `X`, frac_coords: [0.75, 0, 0] },
  ],
  branches: [{ start_index: 0, end_index: 3, name: `GAMMA-X` }],
  labels_dict: { GAMMA: [0, 0, 0], X: [0.75, 0, 0] },
  distance: [0, 1, 2, 3],
  nb_bands: 4,
  bands: [
    [0.0, 0.5, 1.0, 1.5],
    [0.8, 1.3, 1.8, 2.3],
    [1.6, 2.1, 2.6, 3.1],
    [2.4, 2.9, 3.4, 3.9],
  ],
}

const path_mismatch_structure: BaseBandStructure = {
  ...base_band_structure,
  qpoints: [
    { label: `GAMMA`, frac_coords: [0, 0, 0] },
    { label: null, frac_coords: [0.3, 0.3, 0] },
    { label: `K`, frac_coords: [0.5, 0.5, 0] },
  ],
  branches: [{ start_index: 0, end_index: 2, name: `GAMMA-K` }],
  labels_dict: { GAMMA: [0, 0, 0], K: [0.5, 0.5, 0] },
  distance: [0, 1, 2],
  bands: base_band_structure.bands.map((band) => band.slice(0, 3)),
}

const make_unlabeled_band_structure = (
  branch_names = [`segment-1`, `segment-2`],
): BaseBandStructure => ({
  ...base_band_structure,
  qpoints: base_band_structure.qpoints.map((qpoint) => ({ ...qpoint, label: null })),
  branches: branch_names.map((name, branch_idx) => ({
    start_index: branch_idx * 2,
    end_index: branch_idx * 2 + 1,
    name,
  })),
  labels_dict: {},
})

const electronic_bands = [
  [-1.2, -0.6, -0.1, 0.3],
  [-0.6, -0.1, 0.4, 0.9],
  [0.2, 0.8, 1.4, 2.0],
  [1.1, 1.7, 2.3, 2.9],
]
// spin down 0.2 eV above spin up
const spin_polarized_electronic = {
  ...base_band_structure,
  type: `electronic`,
  bands: electronic_bands,
  spin_down_bands: electronic_bands.map((band) => band.map((energy) => energy + 0.2)),
  efermi: 0,
} as BaseBandStructure & { efermi: number; spin_down_bands: number[][] }

// Drawn line stretches: each band is one path across the branches, a subpath per branch
const line_count = (): number =>
  [...document.querySelectorAll(`svg path[fill="none"]`)].reduce(
    (sum, path) => sum + (path.getAttribute(`d`)?.match(/M/g)?.length ?? 0),
    0,
  )
const y_ticks = () =>
  [...document.querySelectorAll(`.y-axis .tick text`)].map(({ textContent }) => textContent)
// the plot's root, or the EmptyState shown instead
const mount_plot = (props: Partial<BandsProps>, width?: number) =>
  mount_sized(Bands, props, { selector: `.scatter, .empty-state`, width })

describe(`Bands component`, () => {
  // Preload the lazy BZ popup and symmetry WASM outside individual test timeouts.
  beforeAll(() =>
    Promise.all([import(`#lib/brillouin/BrillouinZonePopup.svelte`), init_moyo_for_tests()]),
  )

  const two_point: BaseBandStructure = {
    ...base_band_structure,
    qpoints: [base_band_structure.qpoints[0], base_band_structure.qpoints[3]],
    branches: [{ start_index: 0, end_index: 1, name: `GAMMA-X` }],
    distance: [0, 3],
    bands: base_band_structure.bands.map((band) => [band[0], band[3]]),
  }
  const repeated: BaseBandStructure = {
    ...base_band_structure,
    qpoints: base_band_structure.qpoints.map((qpoint, idx) => ({
      ...qpoint,
      label: idx % 2 ? `X` : `GAMMA`,
    })),
    branches: [0, 2].map((start_index) => ({
      start_index,
      end_index: start_index + 1,
      name: `GAMMA-X`,
    })),
  }
  const renamed_paths = {
    qpoints: make_unlabeled_band_structure([`first-a`, `first-b`]),
    renamed: make_unlabeled_band_structure([`renamed-a`, `renamed-b`]),
  }
  type LineCase = [string, BandsProps, number]
  const spin_cases = ([`overlay`, `up_only`, `down_only`] as const).map(
    (band_spin_mode): LineCase => [
      `electronic spin ${band_spin_mode}`,
      { band_structs: { '': spin_polarized_electronic }, band_spin_mode },
      band_spin_mode === `overlay` ? 8 : 4,
    ],
  )
  it.each<LineCase>([
    [`single structure`, { band_structs: { '': base_band_structure } }, 4],
    ...spin_cases,
    [`explicit two-point branch`, { band_structs: { '': two_point } }, 4],
    [`unlabeled branches`, { band_structs: { '': make_unlabeled_band_structure() } }, 8],
    [`renamed unlabeled paths`, { band_structs: renamed_paths, path_mode: `strict` }, 16],
    [`repeated GAMMA-X segments`, { band_structs: { '': repeated } }, 8],
  ])(`renders expected line count for %s`, async (_desc, props, expected_line_count) => {
    await mount_plot(props)
    expect(line_count()).toBe(expected_line_count)
    expect_axis_titles_placed(document.body) // the y title sat 15 px below center
  })

  const hover_second_qpoint = async (plot: HTMLElement, width: number) => {
    const svg = plot_svg(plot)
    svg.getBoundingClientRect = () => DOMRect.fromRect({ width, height: 300 })
    const { x, y } = marker_position(plot, 1)
    svg.dispatchEvent(mouse(`mousemove`, { clientX: x, clientY: y }))
    await new Promise(requestAnimationFrame)
    return svg
  }

  it(`honors legend, display, and hover options, reports the hover in THz`, async () => {
    const on_point_hover = vi.fn()
    const state = { hovered_frequency: null as number | null }
    const plot = await mount_plot(
      bind_props(
        {
          band_structs: { '': base_band_structure },
          units: `cm^-1` as const,
          show_legend: true,
          legend: {},
          // one flag set: the x grid stays off, as without a display
          display: { y_grid: false },
          tooltip: false as const,
          on_point_click: vi.fn(),
          on_point_hover,
          point_tween: { duration: 0 },
        },
        state,
      ),
    )
    expect(plot.querySelector(`.legend`)).not.toBeNull()
    const ticks = plot.querySelectorAll(`.tick`)
    expect(ticks.length).toBeGreaterThan(0)
    for (const axis_tick of ticks) {
      expect(axis_tick.querySelectorAll(`line`)).toHaveLength(1)
    }
    const svg = await hover_second_qpoint(plot, 500)
    expect(on_point_hover).toHaveBeenCalledOnce()
    expect(plot.querySelector(`.plot-tooltip`)).toBeNull()
    // one cm⁻¹ round trip (x · k / k): a few ulp at most
    expect(state.hovered_frequency).toBeCloseTo(0.5, 12)
    await fire(svg, mouse(`mouseleave`))
    expect(state.hovered_frequency).toBeNull()
  })

  it(`tooltip of one of several structures: HTML title, particle, own dispersion`, async () => {
    const steep = {
      ...base_band_structure,
      bands: base_band_structure.bands.map((band) => band.map((freq) => freq * 20)),
    }
    const plot = await mount_plot({
      band_structs: { 'A<sub>1</sub>': base_band_structure, B: steep },
      y_axis: { label: `` },
      on_point_click: vi.fn(),
      point_tween: { duration: 0 },
    })
    await hover_second_qpoint(plot, 400)
    const tooltip = plot.querySelector(`.plot-tooltip`)
    expect(tooltip?.querySelector(`strong sub`)?.textContent).toBe(`1`)
    expect(tooltip?.textContent).toContain(`Phonon frequency: 0.5 THz`)
    expect(tooltip?.textContent).not.toMatch(/[↑↓]/) // no spin channels to tell apart
    // as steep as A gets, though 20× flatter than B
    expect(tooltip?.textContent).toContain(`Dispersion: steep`)
  })

  // every band at the hovered wave vector, named by structure only where several are plotted
  it.each([
    [`one structure`, { A: base_band_structure }, (band: number) => `Band ${band}`],
    [
      `two structures`,
      { A: base_band_structure, B: base_band_structure },
      (band: number, name: string) => `${name} band ${band}`,
    ],
  ] as const)(
    `shared hover of %s lists every band at the wave vector`,
    async (_name, band_structs, label) => {
      const plot = await mount_plot({
        band_structs,
        hover_config: { shared: true },
        on_point_click: vi.fn(),
        point_tween: { duration: 0 },
      })
      await hover_second_qpoint(plot, 400)
      const rows = Object.keys(band_structs).flatMap((name) =>
        [0.5, 1.3, 2.1, 2.9].map((freq, idx) => `${label(idx + 1, name)}: ${freq} THz`),
      )
      expect(shown_text(plot.querySelector(`.plot-tooltip`))).toBe(
        // the header's lines break without whitespace
        `Path: Γ → Xq: [0.250, 0.000, 0.000] ${rows.join(` `)}`,
      )
      // a vertical guide through a ring per band
      expect(plot.querySelectorAll(`.shared-hover circle`)).toHaveLength(rows.length)
      const guide = plot.querySelector(`.shared-hover line`)
      expect(guide?.getAttribute(`x1`)).toBe(guide?.getAttribute(`x2`))
    },
  )

  it(`keeps material/spin visibility through reorder, band/branch changes and spin modes`, async () => {
    const state = fromStore(
      writable({
        band_structs: {
          A: spin_polarized_electronic,
          'A (↑)': { ...base_band_structure, type: `electronic` as const },
        },
        band_spin_mode: `overlay` as BandsSpinMode,
      }),
    )
    const on_hidden_series_change = vi.fn()
    const plot = await mount_plot({
      get band_structs() {
        return state.current.band_structs
      },
      get band_spin_mode() {
        return state.current.band_spin_mode
      },
      on_hidden_series_change,
    })
    // These distinct material/channel identities happen to have the same display label.
    const items = () => [...plot.querySelectorAll<HTMLElement>(`.legend-item`)]
    const hidden = () => items().map((item) => item.classList.contains(`is-hidden`))
    expect(items()).toHaveLength(3)
    expect(line_count()).toBe(12)
    items()[0].click()
    flushSync()
    expect(on_hidden_series_change).toHaveBeenLastCalledWith([JSON.stringify([`A`, `up`])])
    expect(hidden()).toStrictEqual([true, false, false])
    expect(line_count()).toBe(8)

    const changed = {
      ...make_unlabeled_band_structure(),
      type: `electronic` as const,
      efermi: 0,
      nb_bands: 2,
      bands: spin_polarized_electronic.bands.slice(0, 2),
      spin_down_bands: spin_polarized_electronic.spin_down_bands.slice(0, 2),
    }
    state.current = {
      band_structs: { 'A (↑)': changed, A: changed },
      band_spin_mode: `overlay`,
    }
    flushSync()
    expect(items()).toHaveLength(4)
    expect(hidden()).toStrictEqual([false, false, true, false])
    expect(line_count()).toBe(12)
    for (const [band_spin_mode, expected_lines] of [
      [`up_only`, 4],
      [`down_only`, 8],
      [`overlay`, 12],
    ] as const) {
      state.current = { ...state.current, band_spin_mode }
      flushSync()
      expect(line_count()).toBe(expected_lines)
    }
    items()[2].click()
    flushSync()
    expect(line_count()).toBe(16)
    expect(on_hidden_series_change).toHaveBeenLastCalledWith([])
  })

  const mismatched = { canonical: base_band_structure, alt: path_mismatch_structure }
  it(`renders strict-mode mismatch as EmptyState with message`, async () => {
    await mount_plot({
      band_structs: mismatched,
      path_mode: `strict`,
      'data-testid': `strict-mismatch-plot`,
      role: `status`,
      'aria-label': `Bands unavailable`,
    })
    // both throw when the forwarded attributes are missing
    doc_query(`[data-testid="strict-mismatch-plot"]`)
    doc_query(`[role="status"][aria-label="Bands unavailable"]`)
    expect(document.body.textContent).toContain(`different q-point paths`)
    expect(line_count()).toBe(0)
  })

  // Union concatenates the paths and scales their lengths proportionally.
  it.each([
    [`union`, undefined, 8, { GAMMA_X: [0, 3], GAMMA_K: [3, 5] }, `Wave Vector`],
    [`union`, 1, 8, { GAMMA_X: [0, 0.6], GAMMA_K: [0.6, 1] }, `Wave Vector`],
    [`intersection`, undefined, 0, {}, `No plottable band segments`],
  ] as const)(
    `path_mode=%s, path_length %s lays out mismatched paths`,
    async (path_mode, path_length, expected_lines, expected_positions, expected_text) => {
      const state: { x_positions?: Record<string, Vec2> } = { x_positions: undefined }
      await mount_plot(bind_props({ band_structs: mismatched, path_mode, path_length }, state))
      expect(line_count()).toBe(expected_lines)
      expect(state.x_positions).toStrictEqual(expected_positions)
      expect(document.body.textContent).toContain(expected_text)
    },
  )

  // A single structure has legend=null; multiple structures use ScatterPlot's auto rule.
  // oxfmt-ignore
  it.each([
    [`auto hides one`, false, undefined, false],
    [`auto shows two`, true, undefined, true],
    [`true cannot beat legend=null`, false, true, false],
    [`false hides two`, true, false, false],
  ] as const)(`legend visibility: %s`, async (_desc, multi, show_legend, expected) => {
    const shifted = {
      ...base_band_structure,
      bands: base_band_structure.bands.map((band) => band.map((val) => val + 0.5)),
    }
    const plot = await mount_plot({
      band_structs: multi ? { first: base_band_structure, second: shifted } : { "": base_band_structure },
      show_legend,
      show_controls: false,
    })
    expect(Boolean(plot.querySelector(`.legend`))).toBe(expected)
  })

  it.each([`cm^-1`, `cm-1`, `cm⁻¹`])(
    `renders the phonon y-axis in %s as cm⁻¹ and rescales on unit change`,
    async (units) => {
      await mount_plot({
        band_structs: { '': base_band_structure },
        units: units as FrequencyUnit,
        show_controls: true,
        controls_open: true,
      })
      const max_y_tick = () => Math.max(...y_ticks().map(Number))
      expect(document.body.textContent).toContain(`Phonon frequency (cm−1)`)
      // −1 is a raised segment, not the ⁻¹ glyphs fonts set unevenly
      const exponent = doc_query(`.y-axis .axis-label tspan[baseline-shift="super"]`)
      expect(exponent.textContent).toBe(`−1`)
      expect(max_y_tick()).toBeGreaterThan(100) // 0..130 cm⁻¹
      const select = doc_query<HTMLSelectElement>(`#bands-units`)
      expect(select.value).toBe(`cm^-1`)
      select.value = `meV`
      await fire(select, new Event(`change`, { bubbles: true }))
      expect(document.body.textContent).toContain(`Phonon frequency (meV)`)
      // The old zoom range must not survive the unit switch.
      expect(max_y_tick()).toBeGreaterThan(10)
      expect(max_y_tick()).toBeLessThan(20)
      await reset_section(`path`)
      expect(select.value).toBe(`THz`)
    },
  )

  // A stale down_only setting must not hide an unpolarized plot or expose a stray reset.
  it.each([
    [`unpolarized`, false, { ...base_band_structure, type: `electronic` as const }],
    [`spin-polarized`, true, spin_polarized_electronic],
  ])(`%s bands show the Spin control: %s`, async (_label, has_spin, band_structure) => {
    await mount_plot({
      band_structs: { '': band_structure },
      band_spin_mode: `down_only`,
      show_controls: true,
      controls_open: true,
    })
    await vi.waitFor(() => expect(document.querySelector(`#bands-path-mode`)).not.toBeNull())
    expect(line_count()).toBe(4)
    expect(Boolean(document.querySelector(`#bands-spin-mode`))).toBe(has_spin)
    const reset = document.querySelector(`button[title="Reset path to defaults"]`)
    expect(Boolean(reset)).toBe(has_spin)
  })

  it(`forwards flat control props and controls_open binding`, async () => {
    const controls_state = { controls_open: true }
    const props = {
      band_structs: { '': base_band_structure },
      controls_toggle_props: { 'data-testid': `bands-toggle` },
      controls_pane_props: { 'data-testid': `bands-pane`, style: `min-width: 20rem` },
    }
    await mount_plot(bind_props(props, controls_state))
    expect(doc_query(`[data-testid="bands-pane"]`).getAttribute(`style`)).toContain(
      `min-width: 20rem`,
    )
    const path_select = await vi.waitFor(() => doc_query(`#bands-path-mode`))
    const path_section = path_select.closest(`section`)
    expect(path_section).not.toBeNull()
    expect(doc_query(`#bands-units`).closest(`section`)).toBe(path_section)
    await expect_plot_controls(document, controls_state, `bands`)
  })

  // Invalid weights must neither draw nor set the structure-wide maximum.
  it(`scales fat-band ribbons by one max width across bands and segments`, async () => {
    const band_widths = [
      [0.1, 0.2, 1, 0.5],
      [0.01, -1, Infinity, NaN],
    ]
    await mount_plot({
      band_structs: { '': { ...make_unlabeled_band_structure(), band_widths } },
      ribbon_config: { max_width: 100 },
    })
    // half-widths between the upper edge (traced forward) and the lower edge (traced back)
    const half_widths = [...document.querySelectorAll(`path.fat-band-ribbon`)].map((path) => {
      const ys = [...(path.getAttribute(`d`) ?? ``).matchAll(/,(?<y>-?[\d.]+)/g)].map(
        (match) => Number(match.groups?.y),
      )
      const upper = ys.slice(0, ys.length / 2)
      return upper.map((upper_y, idx) => Math.round((ys[ys.length - 1 - idx] - upper_y) / 2))
    })
    // 100 px at the structure-wide max weight 1, ribbons segment by segment, band by band
    expect(half_widths.map(String)).toStrictEqual([`10,20`, `1,0`, `100,50`])
  })

  it.each([
    [`down_only`, [`magnetic (↓)`, `nonmagnetic`], 0],
    [`up_only`, [`magnetic (↑)`, `nonmagnetic`], 4],
    [`overlay`, [`magnetic (↑)`, `magnetic (↓)`, `nonmagnetic`], 4],
  ] as const)(
    `band_spin_mode %s keeps unpolarized materials and ribbons only on drawn lines`,
    async (band_spin_mode, legend, n_ribbons) => {
      const band_widths = spin_polarized_electronic.bands.map(() => [1, 1, 1, 1])
      await mount_plot({
        band_structs: {
          magnetic: { ...spin_polarized_electronic, band_widths },
          nonmagnetic: { ...base_band_structure, type: `electronic` },
        },
        band_spin_mode,
      })
      const labels = [...document.querySelectorAll(`.legend-item`)].map((item) =>
        item.textContent?.trim(),
      )
      expect(labels).toStrictEqual(legend)
      expect(document.querySelectorAll(`path.fat-band-ribbon`)).toHaveLength(n_ribbons)
    },
  )

  it(`emphasizes the selection, extends marker hit areas, draws highlight regions`, async () => {
    const on_point_click = vi.fn()
    await mount_plot({
      band_structs: { '': base_band_structure },
      highlighted_band_index: 2,
      highlighted_qpoint_index: 1,
      highlight_regions: [{ y_min: 0.5, y_max: 1.5, label: `Window` }],
      on_point_click,
    })
    expect(document.querySelectorAll(`g.fill-region path[fill-opacity]`)).toHaveLength(1)
    // background bands (highlights, the imaginary half-plane) keep their look under the pointer
    const region = document.querySelector(`g.fill-region`)
    region?.dispatchEvent(mouse(`mouseenter`))
    flushSync()
    expect(region?.classList.contains(`hovered`)).toBe(false)
    expect(region?.querySelector(`path`)?.getAttribute(`fill-opacity`)).toBe(`0.2`)
    expect(
      document.querySelectorAll(`svg path[fill="none"][stroke*="--bands-selected-color"]`),
    ).toHaveLength(1)
    expect(
      document.querySelectorAll(`svg path[fill="none"][stroke*="--bands-muted-color"]`),
    ).toHaveLength(3)
    expect(document.querySelectorAll(`.effect-ring.selected`)).toHaveLength(1)

    const hit_target = document.querySelector<SVGCircleElement>(`.marker-hit-target`)
    expect(Number(hit_target?.getAttribute(`r`))).toBeGreaterThan(3)
    hit_target?.dispatchEvent(mouse(`click`))
    expect(on_point_click).toHaveBeenCalledOnce()
  })

  // A hover may restyle lines but must not rebuild any band points.
  it.each([null, 2])(
    `line_kwargs callback strokes, highlight moved from band 1 to %s`,
    async (highlighted) => {
      const own_stroke = (band: number, spin: string) =>
        `#${spin === `up` ? `a` : `b`}0${band}`
      const metadata = vi.spyOn(helpers, `build_point_metadata`)
      const highlight = fromStore(writable<number | null>(1))
      await mount_plot({
        band_structs: { '': spin_polarized_electronic },
        line_kwargs: (band_idx: number, spin: string) => ({
          color: own_stroke(band_idx, spin),
        }),
        get highlighted_band_index() {
          return highlight.current
        },
      })
      expect(metadata).toHaveBeenCalledWith(
        expect.objectContaining({ band_idx: 0, spin: `up`, start_idx: 0 }),
      )
      metadata.mockClear()
      highlight.current = highlighted
      flushSync()
      expect(metadata).not.toHaveBeenCalled()
      const series = [...document.querySelectorAll(`g[data-series-id]`)].map((group) => {
        const [, band, spin] = JSON.parse(group.getAttribute(`data-series-id`) ?? `[]`)
        return { band, spin, stroke: group.querySelector(`path`)?.getAttribute(`stroke`) }
      })
      expect(series).toHaveLength(8) // 4 bands × 2 spins
      expect(series.map(({ stroke }) => stroke)).toStrictEqual(
        series.map(({ band, spin }) =>
          highlighted === null || band === highlighted
            ? own_stroke(band, spin)
            : expect.stringContaining(`--bands-muted-color`),
        ),
      )
    },
  )

  it(`line_kwargs callback receives each band's structure label`, async () => {
    const strokes: Record<string, string> = { PBE: `#a00000`, HSE: `#00b000` }
    await mount_plot({
      band_structs: { PBE: spin_polarized_electronic, HSE: spin_polarized_electronic },
      line_kwargs: (_band_idx: number, _spin: string, structure: string) => ({
        color: strokes[structure],
      }),
    })
    const series = [...document.querySelectorAll(`g[data-series-id]`)].map((group) => {
      const [label] = JSON.parse(group.getAttribute(`data-series-id`) ?? `[]`)
      return [label, group.querySelector(`path`)?.getAttribute(`stroke`)]
    })
    expect(new Set(series.map(([label]) => label))).toStrictEqual(new Set([`PBE`, `HSE`]))
    expect(series).toStrictEqual(series.map(([label]) => [label, strokes[label ?? ``]]))
  })

  it.each([
    [[0, 3], true],
    [[2, 9], false],
  ] as [Vec2, boolean][])(`shades q-point range %j: %s`, async (range, on_path) => {
    const plot = await mount_plot({
      band_structs: { '': base_band_structure },
      highlighted_qpoint_range: range,
    })
    const rect = plot.querySelector(`rect.highlighted-segment`)
    expect(rect !== null).toBe(on_path)
    if (!rect) return
    const tick_x = (label: string): number =>
      translate_of(
        [...plot.querySelectorAll(`.x-axis .tick`)].find(
          (node) => node.querySelector(`text`)?.textContent === label,
        ),
      ).x
    const { x: rect_x, width } = svg_rect(rect)
    expect(rect_x).toBeCloseTo(tick_x(`Γ`), 6)
    expect(rect_x + width).toBeCloseTo(tick_x(`X`), 6)
  })

  // Bands 0 and 1 of the fixture cross E_F = 0 (a metal). Occupations decide filling over E_F:
  // a non-SCF line-mode VBM can rise above the SCF E_F (here by 30 meV). The label sits in the
  // right margin only when all of it fits (80 px would clip "(indirect)").
  const filled_below_band_2 = [1, 1, 0, 0].map((occupation) => Array(4).fill(occupation))
  it.each([
    [`semiconductor`, -0.95, undefined, /Eg:\s*0\.25 eV/, 80, `end`], // bands 0-1 top at -0.05, band 2 at 0.2
    [
      `VBM above E_F but insulating occupations`,
      -0.87,
      filled_below_band_2,
      /Eg:\s*0\.17 eV/,
      200,
      `start`,
    ],
  ])(
    `electronic gap annotation for a %s ignores the units prop`,
    async (_desc, shift, occupations, gap_label, pad_r, anchor) => {
      const bands = spin_polarized_electronic.bands.map((band, band_idx) =>
        band.map((energy) => energy + (band_idx < 2 ? shift : 0)),
      )
      await mount_plot({
        band_structs: { '': { ...spin_polarized_electronic, bands, occupations } },
        band_spin_mode: `up_only`,
        units: `cm^-1`,
        show_gap_annotation: true,
        padding: { r: pad_r },
      })
      expect(document.body.textContent).toContain(`Electron energy (eV)`)
      expect(document.body.textContent).toMatch(gap_label)
      expect(doc_query(`.gap-label`).getAttribute(`text-anchor`)).toBe(anchor)
    },
  )

  // VBM/CBM markers sit on the path at their q-points; direct gaps stack them on one q-point
  const { spin_down_bands: _spin_down, ...unpolarized_electronic } = spin_polarized_electronic
  // oxfmt-ignore
  it.each([
    // VBM at q-point 3, CBM at q-point 0 (the semiconductor case above)
    [`indirect`, spin_polarized_electronic.bands.map((band, idx) => band.map((energy) => energy + (idx < 2 ? -0.95 : 0))), `overlay`, /^VBM −0\.05 eV, band 2 \(spin up\)$/],
    [`direct`, [[-1, -0.5, -0.2, -0.6], [1, 0.6, 0.3, 0.8]], null, /^VBM −0\.2 eV, band 1$/],
  ] as const)(`marks VBM and CBM on the path (%s gap)`, async (kind, gap_bands, spin_mode, vbm_title) => {
    const bands = gap_bands.map((band) => [...band])
    const band_structure = spin_mode
      ? { ...spin_polarized_electronic, bands, spin_down_bands: spin_polarized_electronic.spin_down_bands.map((band) => band.map((energy) => energy + 5)) }
      : { ...unpolarized_electronic, bands, nb_bands: bands.length }
    await mount_plot({
      band_structs: { '': band_structure },
      show_gap_annotation: true,
      ...(spin_mode && { band_spin_mode: spin_mode }),
    })
    expect(doc_query(`.gap-label .gap-kind`).textContent?.trim()).toBe(`(${kind})`)
    const markers = [...document.querySelectorAll(`circle.band-edge`)]
    expect(markers.map((marker) => marker.classList.contains(`vbm`))).toStrictEqual([true, false])
    const [vbm_x, cbm_x] = markers.map((marker) => Number(marker.getAttribute(`cx`)))
    expect(vbm_x === cbm_x).toBe(kind === `direct`)
    expect(markers[0].querySelector(`title`)?.textContent?.trim()).toMatch(vbm_title)
    expect(document.querySelector(`line.gap-transition`)).not.toBeNull()
  })

  it(`keeps plotting with a notice when occupations miss a spin-down channel`, async () => {
    await mount_plot({
      band_structs: { '': { ...spin_polarized_electronic, occupations: filled_below_band_2 } },
      band_spin_mode: `overlay`,
      show_gap_annotation: true,
    })
    // in the shared top-center notice column, clear of the corner controls
    expect(doc_query(`.viewer-notices .gap-error`).textContent).toMatch(
      /Invalid band occupations: electronic_band_gap: 0 spin-down occupation rows for 4 bands/,
    )
    expect(line_count()).toBe(8) // 4 bands × 2 spins
    expect(document.body.textContent).not.toMatch(/Eg:/)
  })

  // λ_qν on Γ (4 modes), between path q-points (one NaN mode), off the path and on X (4 modes)
  const mode_values = {
    label: `λ<sub>qν</sub>`,
    qpoints: [
      [0, 0, 0],
      [0.125, 0, 0],
      [0.5, 0.5, 0],
      [0.75, 0, 0],
    ] as Vec3[],
    frequencies: [
      [0, 0.8, 1.6, 2.4],
      [0.25, 1, 1.9, 2.6],
      [1, 2, 3, 4],
      [1.5, 2.3, 3.1, 3.9],
    ],
    values: [
      [0.1, 0.2, 0.3, 0.4],
      [0.5, NaN, 0.2, 0.1],
      [9, 9, 9, 9],
      [0.3, 0.2, 0.1, 0],
    ],
  }
  const with_lattice = { ...base_band_structure, recip_lattice: cubic_matrix(1) }

  // B on 6 q-points along the same branch, its bands 0.1 THz above A's line throughout
  const dense: BaseBandStructure = {
    ...base_band_structure,
    qpoints: [0, 0.15, 0.3, 0.45, 0.6, 0.75].map((frac, idx) => ({
      label: [`GAMMA`, null, null, null, null, `X`][idx],
      frac_coords: [frac, 0, 0] as Vec3,
    })),
    branches: [{ start_index: 0, end_index: 5, name: `GAMMA-X` }],
    distance: [0, 0.6, 1.2, 1.8, 2.4, 3],
    bands: [0, 0.8, 1.6, 2.4].map((offset) =>
      [0, 0.6, 1.2, 1.8, 2.4, 3].map((dist) => offset + 0.5 * dist + 0.1),
    ),
  }
  const jump_structure: BaseBandStructure = {
    ...base_band_structure,
    qpoints: [`GAMMA`, `K`, `U`, `X`].map((label, idx) => ({
      label,
      frac_coords: base_band_structure.qpoints[idx].frac_coords,
    })),
    branches: [
      { start_index: 0, end_index: 1, name: `GAMMA-K` },
      { start_index: 2, end_index: 3, name: `U-X` },
    ],
    distance: [0, 1, 1, 2],
  }
  // the tooltip of series 0's point `point_idx`, named through ScatterPlot's own props (header
  // lines break without whitespace)
  it.each<[string, Partial<BandsProps>, number, string]>([
    [
      `a lone band point`,
      { band_structs: { '': base_band_structure } },
      0,
      `Phonon frequency: 0 THz Path: Γ → X Band: 1 / 4 (acoustic) At: Γ q: [0.000, 0.000, 0.000] Dispersion: steep`,
    ],
    [
      // the two sides of a jump share an x but not their path
      `the first point after a jump`,
      { band_structs: { '': jump_structure } },
      2,
      `Phonon frequency: 1 THz Path: U → X Band: 1 / 4 (acoustic) At: U q: [0.500, 0.000, 0.000] Dispersion: steep`,
    ],
    [
      `both spins of every band`,
      { band_structs: { '': spin_polarized_electronic }, hover_config: { shared: true } },
      0,
      `Path: Γ → XAt: Γk: [0.000, 0.000, 0.000] Band 1 ↑: -1.2 eV Band 1 ↓: -1 eV Band 2 ↑: -0.6 eV Band 2 ↓: -0.4 eV Band 3 ↑: 0.2 eV Band 3 ↓: 0.4 eV Band 4 ↑: 1.1 eV Band 4 ↓: 1.3 eV`,
    ],
    [
      `a structure sampled at other wave vectors off its lines`,
      { band_structs: { A: base_band_structure, B: dense }, hover_config: { shared: true } },
      1,
      `Path: Γ → Xq: [0.250, 0.000, 0.000] A band 1: 0.5 THz A band 2: 1.3 THz A band 3: 2.1 THz A band 4: 2.9 THz B band 1: ≈ 0.6 THz B band 2: ≈ 1.4 THz B band 3: ≈ 2.2 THz B band 4: ≈ 3 THz`,
    ],
    [
      `mode-value markers by their own label and value`,
      { band_structs: { '': with_lattice }, mode_values, hover_config: { shared: true } },
      0,
      `Path: Γ → XAt: Γq: [0.000, 0.000, 0.000] Band 1: 0 THz Band 2: 0.8 THz Band 3: 1.6 THz Band 4: 2.4 THz λqν: 0.1`,
    ],
  ])(`tooltip reads %s`, async (_name, props, point_idx, text) => {
    const x = point_idx === 2 ? 1 : 0 // x = 1 is the jump
    const tooltip_point = { x, y: 0, series_idx: 0, point_idx }
    const plot = await mount_plot({ ...props, tooltip_point, hovered: true } as BandsProps)
    expect(shown_text(plot.querySelector(`.plot-tooltip`))).toBe(text)
  })
  // oxfmt-ignore
  it.each<[string, Partial<BandsProps>, number, string | null]>([
    [`on-path q-points as markers`, { band_structs: { '': with_lattice }, mode_values }, 11, null],
    [`from the structure's lattice`, { band_structs: { '': base_band_structure }, structure: make_crystal(1, [[`Cu`, [0, 0, 0]]]), mode_values }, 11, null],
    [`none without a lattice`, { band_structs: { '': base_band_structure }, mode_values }, 0, `λqν needs a reciprocal lattice`],
    [`none off the path`, { band_structs: { '': with_lattice }, mode_values: { ...mode_values, qpoints: mode_values.qpoints.map(() => [0.5, 0.5, 0] as Vec3) } }, 0, `None of the 4 q-points of λqν lie on the band path`],
    [`none for ragged values`, { band_structs: { '': with_lattice }, mode_values: { ...mode_values, values: [[0.1]] } }, 0, `Invalid λqν: values must have one row per q-point (4), got 1`],
  ])(`mode_values: %s`, async (_desc, props, n_markers, notice) => {
    // as SVG to inspect each marker (they paint on a canvas by default, see below)
    const plot = await mount_plot({ ...props, show_controls: false, marker_renderer: `svg` })
    expect(plot.querySelectorAll(`path.marker`)).toHaveLength(n_markers)
    // each a triangle (two L segments, whatever the band count) outlined by a hairline in the
    // page's colour, resolved to one the canvas renderer can paint: no --page-bg here, so light
    // mode's white
    for (const marker of plot.querySelectorAll(`path.marker`)) {
      expect([
        marker.getAttribute(`stroke`),
        marker.getAttribute(`stroke-width`),
        marker.getAttribute(`d`)?.match(/L/g)?.length,
      ]).toStrictEqual([`white`, `0.5`, 2])
    }
    // the HTML label renders sanitized, its subscript a real <sub>, beside the bar rather than
    // a line above it, so the bar fits over the bands of short plots
    const colorbar = plot.querySelector(`.colorbar`)
    expect(colorbar?.querySelector(`.label sub`)?.textContent ?? null).toBe(
      n_markers ? `qν` : null,
    )
    expect(colorbar?.querySelector(`.title-row`)?.classList.contains(`left`) ?? null).toBe(
      n_markers ? true : null,
    )
    expect(document.querySelector(`.mode-values-error`)?.textContent?.trim() ?? null).toStrictEqual(
      notice && expect.stringContaining(notice),
    )
    expect(line_count()).toBe(4) // the bands stay
  })

  // Measured points on with_lattice's Γ→X (q 0..0.75 along x, x = 0..3): q/8 between band 0's
  // 0 and 0.5 (exactly on it), [0, 1/4, 0] only on the path through a rotation, q = 1/2 nearer
  // band 1 (1.8) than band 0 (1.0), and a point off the path
  const experimental = {
    label: `INS`,
    qpoints: [
      [0.125, 0, 0],
      [0, 0.25, 0],
      [0.5, 0, 0],
      [0.3, 0.3, 0.3],
    ] as Vec3[],
    frequencies: [0.25, 1, 1.9, 5],
    uncertainties: [0.05, 0.05, 0.1, 0.1],
  }
  const experimental_props = {
    band_structs: { '': with_lattice },
    experimental,
    show_controls: false,
    marker_renderer: `svg`,
    point_tween: { duration: 0 },
  } as const
  // a measured point's wave vector is as measured, so its tooltip says in which cell unless
  // the primitive one. Series 4 follows the four bands, which a shared hover reads off their
  // lines at the measured wave vector; beside a hovered band the measured point says where
  // it is from
  it.each<[string, Partial<BandsProps>, number, string]>([
    [
      `alone`,
      {},
      4,
      `Phonon frequency: 0.25 THz Path: Γ → X q: [0.125, 0.000, 0.000] σ: 0.05 THz Δ = +0 THz (path stretch RMS 0.0707 THz)`,
    ],
    [
      `alone, in its own cell`,
      { experimental: { ...experimental, cell: cubic_matrix(1) } },
      4,
      `Phonon frequency: 0.25 THz Path: Γ → X q: [0.125, 0.000, 0.000] (own cell) σ: 0.05 THz Δ = +0 THz (path stretch RMS 0.0707 THz)`,
    ],
    [
      `under a shared hover with the bands read there`,
      {
        experimental: { ...experimental, cell: cubic_matrix(1) },
        hover_config: { shared: true },
      },
      4,
      `Path: Γ → Xq: [0.125, 0.000, 0.000] (own cell) Band 1: ≈ 0.25 THz Band 2: ≈ 1.05 THz Band 3: ≈ 1.85 THz Band 4: ≈ 2.65 THz INS: 0.25 THz`,
    ],
    [
      `beside a hovered band`,
      {
        experimental: { ...experimental, cell: cubic_matrix(1) },
        hover_config: { shared: true, threshold_px: 200 },
      },
      0,
      `Path: Γ → XAt: Γq: [0.000, 0.000, 0.000] Band 1: 0 THz Band 2: 0.8 THz Band 3: 1.6 THz Band 4: 2.4 THz INS: 0.25 THz at [0.125, 0.000, 0.000] (own cell)`,
    ],
  ])(
    `experimental: tooltip of a measured point %s`,
    async (_desc, props, series_idx, text) => {
      const tooltip_point = { x: 0, y: 0, series_idx, point_idx: 0 }
      const plot = await mount_plot({
        ...experimental_props,
        ...props,
        tooltip_point,
        hovered: true,
      } as BandsProps)
      expect(shown_text(plot.querySelector(`.plot-tooltip`))).toBe(text)
    },
  )
  const notice_text = (cls: string) =>
    document.querySelector(`.${cls}`)?.textContent?.trim() ?? null
  const legend_items = (plot: Element) =>
    [...plot.querySelectorAll(`.legend-item`)].map(({ textContent }) => textContent?.trim())

  it.each<[FrequencyUnit, string]>([
    [`THz`, `RMS 0.0707 THz`],
    // 0.0707107 THz × 4.13567 meV/THz
    [`meV`, `RMS 0.292 meV`],
  ])(
    `experimental: markers with error bars, legend entry and RMS in %s`,
    async (units, rms) => {
      const state = { experimental_deviations: undefined as ModelDeviation[] | undefined }
      const plot = await mount_plot(bind_props({ ...experimental_props, units }, state))
      // the two on-path points (the rotated one needs a point group, the last lies off the path)
      expect(plot.querySelectorAll(`path.marker`)).toHaveLength(2)
      expect(line_count()).toBe(4)
      expect(legend_items(plot)).toStrictEqual([`Structure 1 · ${rms}`, `INS`])
      expect(notice_text(`experimental-notice`)).toContain(
        `2 of 4 measured points of INS lie nowhere on the band path, e.g. at q = [0, 0.25, 0], [0.3, 0.3, 0.3] (matched without point-group symmetry`,
      )
      // Δ in the data unit (THz) whatever the display unit: 0.25 − 0.25 and 1.8 − 1.9
      const [deviation] = state.experimental_deviations ?? []
      expect(deviation.deltas[0]).toBe(0) // 0.5 × (0 + 0.5) − 0.25, exact in binary
      expect(Math.abs((deviation.deltas[1] ?? NaN) + 0.1)).toBeLessThan(1e-12)
      expect(Math.abs((deviation.overall?.rms ?? NaN) - Math.sqrt(0.01 / 2))).toBeLessThan(
        1e-12,
      )
    },
  )

  // [0.3, 0.3, 0] lies only on alt's Γ→K (its 2nd q-point: bands 0.5, 1.3, 2.1, 2.9), also
  // where alt reduces it in another basis of one lattice (b_2' = b_1 + b_2: Γ→K is [0, ξ, 0])
  // oxfmt-ignore
  const skewed_alt = {
    ...path_mismatch_structure,
    qpoints: path_mismatch_structure.qpoints.map(({ label, frac_coords: [q_x, q_y, q_z] }) => ({ label, frac_coords: [q_x - q_y, q_y, q_z] as Vec3 })),
    labels_dict: { GAMMA: [0, 0, 0] as Vec3, K: [0, 0.5, 0] as Vec3 },
    recip_lattice: [[1, 0, 0], [1, 1, 0], [0, 0, 1]] as Matrix3x3,
  }
  it.each([
    [`its own basis`, { ...path_mismatch_structure, recip_lattice: cubic_matrix(1) }],
    [`a skewed basis`, skewed_alt],
  ])(
    `experimental: union mode lands points on segments only a later structure has (%s)`,
    async (_desc, alt) => {
      const state = { experimental_deviations: undefined as ModelDeviation[] | undefined }
      const plot = await mount_plot(
        bind_props(
          {
            ...experimental_props,
            band_structs: { canonical: with_lattice, alt },
            path_mode: `union` as const,
            experimental: {
              label: `INS`,
              qpoints: [
                [0.125, 0, 0],
                [0, 0, 0.5],
                [0.3, 0.3, 0],
                [0.0625, 0, 0],
              ] as Vec3[],
              frequencies: [0.25, 9, 1.2, 0.125],
            },
          },
          state,
        ),
      )
      expect(plot.querySelectorAll(`path.marker`)).toHaveLength(3)
      expect(notice_text(`experimental-notice`)).toContain(
        `1 of 4 measured points of INS lie nowhere`,
      )
      // each model is measured on its own branch only: 0.25 − 0.25 and 0.125 − 0.125 on Γ→X, 1.3 −
      // 1.2 on Γ→K, so the legend says how many points each RMS spans
      const [canonical, alt_deviation] = state.experimental_deviations ?? []
      expect(canonical.deltas.map((delta) => delta !== null)).toStrictEqual([
        true,
        false,
        true,
      ])
      expect(alt_deviation.deltas[0]).toBeNull()
      expect(Math.abs((alt_deviation.deltas[1] ?? NaN) - 0.1)).toBeLessThan(1e-12)
      expect(legend_items(plot)).toStrictEqual([
        `canonical · RMS 0 THz over 2 points`,
        `alt · RMS 0.1 THz over 1 point`,
        `INS`,
      ])
    },
  )

  // one band structure under two labels: its points land once, compared with both
  it(`experimental: a band structure passed twice lands its points once`, async () => {
    const state = { experimental_deviations: undefined as ModelDeviation[] | undefined }
    const band_structs = { first: with_lattice, second: with_lattice }
    const plot = await mount_plot(bind_props({ ...experimental_props, band_structs }, state))
    expect(plot.querySelectorAll(`path.marker`)).toHaveLength(2)
    const counts = state.experimental_deviations?.map(({ overall }) => overall?.count)
    expect(counts).toStrictEqual([2, 2])
    // a measured point's tooltip keys each model's Δ to its band colour
    const svg = plot_svg(plot)
    svg.getBoundingClientRect = () => DOMRect.fromRect({ width: 400, height: 300 })
    const point = marker_position(plot, 0)
    svg.dispatchEvent(mouse(`mousemove`, { clientX: point.x, clientY: point.y }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const keys = [...plot.querySelectorAll<HTMLElement>(`.plot-tooltip .color-key`)].map(
      (key) => [key.textContent, key.style.getPropertyValue(`--key-color`)],
    )
    expect(keys).toStrictEqual([
      [`first`, plot_color(0)],
      [`second`, plot_color(1)],
    ])
  })

  // one model, or two side by side (with_lattice twice: equal Δ at each measured point)
  it.each([
    [1, { '': with_lattice }],
    [2, { first: with_lattice, second: with_lattice }],
  ])(
    `experimental difference mode: ω_model − ω_exp of %i model(s) around a zero line`,
    async (n_models, band_structs) => {
      const plot = await mount_plot({
        ...experimental_props,
        band_structs,
        experimental_mode: `difference`,
        y_axis: { label: `Magnon energy` }, // names the dispersion, not its deviations
      })
      // no band lines, one marker per model and measured point on the path
      expect(line_count()).toBe(0)
      expect(plot.querySelectorAll(`path.marker`)).toHaveLength(2 * n_models)
      const zero_y = Number(plot.querySelector(`.difference-zero-line`)?.getAttribute(`y1`))
      expect(zero_y).toBeGreaterThan(0)
      const [on_band, below] = [0, 1].map((idx) => marker_position(plot, idx))
      // Δ = 0 sits on the zero line, Δ = −0.1 below it (larger pixel y)
      expect(Math.abs(on_band.y - zero_y)).toBeLessThan(1e-9)
      expect(below.y).toBeGreaterThan(zero_y + 1)
      expect(plot.querySelector(`.y-axis`)?.textContent).toMatch(/ωmodel − ωexp \(THz\)/)
      // the measured 1σ once, as a box around zero per measured point in one path, instead of
      // an error bar on every model's marker
      expect(plot.querySelectorAll(`path.error-bars`)).toHaveLength(0)
      const bands = plot.querySelectorAll(`path.difference-sigma-band`)
      expect(bands).toHaveLength(1)
      const boxes = [
        ...(bands[0].getAttribute(`d`) ?? ``).matchAll(
          /M(?<left>[^,]+),(?<top>[^h]+)h(?<width>[^V]+)V(?<bottom>[^h]+)h/g,
        ),
      ].map(({ groups }) =>
        Object.fromEntries(
          Object.entries(groups ?? {}).map(([key, val]) => [key, Number(val)]),
        ),
      )
      expect(boxes).toHaveLength(2)
      const [{ left, top, width: box_width, bottom }, { top: wide_top }] = boxes
      expect(Math.abs((top + bottom) / 2 - zero_y)).toBeLessThan(1e-9)
      // σ = 0.05 and 0.1 THz: the second box twice as tall
      expect(Math.abs((zero_y - wide_top) / (zero_y - top) - 2)).toBeLessThan(1e-9)
      // the models' markers of one measured point sit side by side, `step` pixels apart around
      // the point's own x (the box centre), at one y: an offset in pixels, not in the data
      const step = (box_width - 8) / Math.max(1, n_models - 1)
      if (n_models === 1) expect(step).toBe(0)
      else expect(step > 0 && step <= 5).toBe(true)
      const group = Array.from({ length: n_models }, (_, model_idx) =>
        marker_position(plot, 2 * model_idx),
      )
      for (const [rank, { x, y }] of group.entries()) {
        const expected_x = left + box_width / 2 + (rank - (n_models - 1) / 2) * step
        expect(Math.abs(x - expected_x)).toBeLessThan(1e-9)
        expect(y).toBe(on_band.y)
      }
    },
  )

  // oxfmt-ignore
  it.each<[string, Partial<BandsProps>, string]>([
    [`no lattice`, { band_structs: { '': base_band_structure } }, `INS: needs a reciprocal lattice`],
    [`a conventional cell without a structure`, { experimental: { ...experimental, cell: `conventional` } }, `INS: cell 'conventional' needs a structure to analyze`],
    [`ragged frequencies`, { experimental: { ...experimental, frequencies: [1] } }, `INS: frequencies must be 4 finite numbers`],
    [`no label`, { experimental: { ...experimental, label: undefined } as never }, `experimental: label must be a string`],
    [`a structure in another frame`, { structure: make_crystal(3, [[`Cu`, [0, 0, 0]]]) }, `INS: The conventional cell is not integer`],
    [`a failed symmetry analysis`, { structure: make_crystal(2 * Math.PI, []) }, `INS: symmetry analysis failed`],
  ])(`experimental: none for %s`, async (_desc, props, notice) => {
    // the dispersion, not an empty difference plot
    const plot = await mount_plot({ ...experimental_props, experimental_mode: `difference`, ...props })
    await vi.waitFor(() => expect(notice_text(`experimental-error`)).toContain(notice))
    expect(plot.querySelectorAll(`path.marker`)).toHaveLength(0)
    expect(line_count()).toBe(4) // the bands stay
  })

  // The identity reciprocal lattice requires a cubic cell of edge 2π.
  it(`experimental: structures swapped while their symmetry is analyzed`, async () => {
    const current = fromStore(writable(make_crystal(3, [[`Cu`, [0, 0, 0]]])))
    const plot = await mount_plot({
      ...experimental_props,
      get structure() {
        return current.current
      },
    })
    const markers = () => plot.querySelectorAll(`path.marker`)
    await vi.waitFor(() => expect(notice_text(`experimental-error`)).toContain(`not integer`))
    const { analyze_structure_symmetry } = crystal_analysis
    const analyze = vi.spyOn(crystal_analysis, `analyze_structure_symmetry`)
    const held = Promise.withResolvers<undefined>()
    analyze.mockImplementationOnce(async (...args) => {
      await held.promise
      return analyze_structure_symmetry(...args)
    })
    current.current = make_crystal(2 * Math.PI, [[`Cu`, [0, 0, 0]]])
    flushSync()
    await vi.waitFor(() => expect(analyze).toHaveBeenCalledOnce(), { interval: 1 })
    expect(markers()).toHaveLength(0)
    expect(notice_text(`experimental-error`)).toBeNull()
    current.current = make_crystal(2 * Math.PI, [[`Cu`, [0, 0, 0]]])
    flushSync()
    await vi.waitFor(() => expect(markers()).toHaveLength(4))
    held.resolve(undefined)
    await Promise.allSettled([analyze.mock.results[0].value])
    await settle()
    expect(markers()).toHaveLength(4)
    expect(notice_text(`experimental-error`)).toBeNull()
  })

  // the structure's point group (moyo, loaded on demand) brings [0, 1/4, 0] onto Γ→X, twice:
  // at [1/4, 0, 0] and, as the path runs past the zone boundary to 3/4 ≡ -1/4, at its end
  it(`experimental: a structure's symmetry matches rotated q-points`, async () => {
    const plot = await mount_plot({
      ...experimental_props,
      band_structs: { '': base_band_structure },
      structure: make_crystal(1, [[`Cu`, [0, 0, 0]]]),
    })
    await vi.waitFor(() => expect(plot.querySelectorAll(`path.marker`)).toHaveLength(4))
    const xs = [0, 1, 2, 3]
      .map((idx) => marker_position(plot, idx).x)
      .toSorted((lhs, rhs) => lhs - rhs)
    const x_scale = (xs[3] - xs[0]) / (3 - 0.5) // markers at x 0.5, 1, 2 and 3
    expect(xs.map((px) => Number(((px - xs[0]) / x_scale + 0.5).toFixed(9)))).toStrictEqual([
      0.5, 1, 2, 3,
    ])
    expect(notice_text(`experimental-notice`)).toBe(
      `1 of 4 measured points of INS lie nowhere on the band path, e.g. at q = [0.3, 0.3, 0.3]`,
    )
  })

  // [0, 1/4, 0] lands only through a rotation (twice, as above), [-1/8, 0, 0] only as -q (or
  // through inversion), [1/2, 0, 0] as given, [0.3, 0.3, 0.3] never. symmetry `none` keeps q as
  // given only, and without a conventional cell never asks for the structure's symmetry.
  // oxfmt-ignore
  it.each<[string, `crystal` | `none` | undefined, boolean, number, string, boolean]>([
    [`crystal (default) with a structure`, undefined, true, 4, `1 of 4 measured points of INS lie nowhere on the band path, e.g. at q = [0.3, 0.3, 0.3]`, true],
    [`crystal without a structure`, `crystal`, false, 2, `2 of 4 measured points of INS lie nowhere on the band path, e.g. at q = [0, 0.25, 0], [0.3, 0.3, 0.3] (matched without point-group symmetry`, false],
    [`none with a structure`, `none`, true, 1, `3 of 4 measured points of INS lie nowhere on the band path, e.g. at q = [0, 0.25, 0], [−0.125, 0, 0], [0.3, 0.3, 0.3]`, false],
  ])(`experimental: symmetry %s`, async (_desc, symmetry, with_structure, n_markers, notice, analyzed) => {
    const analyze = vi.spyOn(crystal_analysis, `analyze_structure_symmetry`)
    const qpoints: Vec3[] = [[0, 0.25, 0], [-0.125, 0, 0], [0.5, 0, 0], [0.3, 0.3, 0.3]]
    const plot = await mount_plot({
      ...experimental_props,
      // the structure's lattice or with_lattice's places the q-points
      ...(with_structure
        ? { band_structs: { '': base_band_structure }, structure: make_crystal(1, [[`Cu`, [0, 0, 0]]]) }
        : { band_structs: { '': with_lattice } }),
      experimental: { ...experimental, qpoints, ...(symmetry && { symmetry }) },
    })
    await vi.waitFor(() => expect(notice_text(`experimental-notice`)).toContain(notice))
    expect(plot.querySelectorAll(`path.marker`)).toHaveLength(n_markers)
    expect(analyze.mock.calls.length > 0).toBe(analyzed)
  })

  // A q mesh's markers redraw on every frame of a sweep: one canvas instead of a component each
  it(`paints mode markers on a canvas unless told otherwise`, async () => {
    const plot = await mount_plot({ band_structs: { '': with_lattice }, mode_values })
    expect(plot.querySelectorAll(`path.marker`)).toHaveLength(0)
    expect(plot.querySelector(`foreignObject`)).not.toBeNull()
  })

  const tick_labels = () => [
    ...document.querySelectorAll<SVGTextElement>(`.x-axis .tick text`),
  ]

  it(`returns both axes to their pinned ranges after a double-click view reset`, async () => {
    // a path end D3's nice() would round up (3.3 -> 3.5), unlike the fixture's 0..3
    const band_structs = { ...spin_polarized_electronic, distance: [0, 1.1, 2.2, 3.3] }
    await mount_plot({ band_structs: { '': band_structs } })
    const svg = plot_svg()
    // the padded energy range differs from the nice()-rounded auto range too
    const y_before = y_ticks()
    // x of the last symmetry-point tick (X) and where the Fermi line stops
    const last_tick_x = () => translate_of(tick_labels().at(-1)?.closest(`.tick`)).x
    const fermi_x_end = () =>
      Number(document.querySelector(`.fermi-level-line`)?.getAttribute(`x2`))
    const before = last_tick_x()
    expect(before).toBeGreaterThan(300)
    expect(fermi_x_end()).toBeCloseTo(before, 6)

    // the reset must restore the k-path range Bands pinned via x_axis.range; clearing it would
    // drop the plot to a nice-rounded auto range with the k-path ending short of the frame
    await fire(svg, mouse(`dblclick`))
    expect(last_tick_x()).toBeCloseTo(before, 6)
    expect(fermi_x_end()).toBeCloseTo(before, 6)
    expect(y_ticks()).toStrictEqual(y_before)
  })

  it(`drops a bound view while no plot is shown so a remount fits the new path`, async () => {
    // BandsAndDos keeps the bound view in sync state that outlives the plot, which unmounts
    // while no band data is loaded; the remounted plot must not restore the old path's range
    const state = fromStore(
      writable<{
        band_structs: Record<string, BaseBandStructure>
        view?: Partial<AxisRanges>
      }>({ band_structs: { '': base_band_structure } }),
    )
    await mount_plot({
      get band_structs() {
        return state.current.band_structs
      },
      get view() {
        return state.current.view
      },
      set view(view) {
        state.current = { ...state.current, view }
      },
    })
    expect(state.current.view?.x).toStrictEqual([0, 3])
    state.current = { ...state.current, band_structs: {} }
    flushSync()
    expect(document.querySelector(`.scatter`)).toBeNull()
    const long_path = { ...base_band_structure, distance: [0, 10, 20, 30] }
    state.current = { ...state.current, band_structs: { '': long_path } }
    await tick()
    expect(state.current.view?.x).toStrictEqual([0, 30])
  })

  it(`renders with a caller range that is itself unset without looping`, async () => {
    // the reset restore must not re-assign a default whose own range is invalid forever
    await mount_plot({
      band_structs: { '': base_band_structure },
      x_axis: { range: [null, null] },
    })
    expect(() => flushSync()).not.toThrow()
    expect(tick_labels()).toHaveLength(2)
  })

  // Reciprocal lattice of the cubic a=3 cell, as pymatgen/phonopy inputs carry it
  const recip_lattice_a3 = cubic_matrix((2 * Math.PI) / 3)

  it.each([
    [`no reciprocal lattice`, {}, false],
    [`a structure prop`, { structure: make_crystal(3, [[`Si`, [0, 0, 0]]]) }, true],
  ])(
    `symmetry-point tick labels are buttons only with a k lattice (%s)`,
    async (_name, props, clickable) => {
      await mount_plot({ band_structs: { '': base_band_structure }, ...props })
      const labels = tick_labels()
      expect(labels.map((label) => label.textContent?.trim())).toStrictEqual([`Γ`, `X`])
      expect(labels.every((label) => label.hasAttribute(`role`) === clickable)).toBe(true)
    },
  )

  const lazy_import = { timeout: 8000 }
  const bz_popup = () => vi.waitFor(() => doc_query(`.bz-popup`), lazy_import)

  it(`opens a Brillouin zone popup marking the clicked symmetry point`, async () => {
    // the band data's own reciprocal lattice is enough, no structure needed. The path is
    // stored one reciprocal lattice vector out (Γ+b₁ → X+b₁), so the drawn branch folds back
    // by -b₁ while X+b₁ = (1.5, 0, 0) folded alone lands on the opposite face (-0.5, 0, 0)
    const shifted_path = {
      ...base_band_structure,
      qpoints: base_band_structure.qpoints.map(({ label }, idx) => ({
        label,
        frac_coords: [1 + idx / 6, 0, 0] as Vec3,
      })),
      recip_lattice: recip_lattice_a3,
    }
    await mount_plot({ band_structs: { '': shifted_path } })
    const labels = tick_labels()
    expect(labels.every((label) => label.getAttribute(`role`) === `button`)).toBe(true)
    expect(document.querySelector(`.bz-popup`)).toBeNull()

    await fire(labels[1], mouse(`click`))
    const popup = await bz_popup()
    expect(popup.classList.contains(`manual`)).toBe(true)
    // the popup sits inside the plot wrapper so it scrolls/clips with the plot
    expect(popup.closest(`.scatter`)).not.toBeNull()
    const stats = popup.querySelector(`.bz-popup-stats`)
    expect(stats?.querySelector(`strong`)?.textContent).toBe(`X`)
    // fractional coords of X in the fixture; its Cartesian position is the drawn path's X
    // (folded with its branch), k_x = +0.5 * 2π/3 ≈ 1.05, not the opposite face X folds to alone
    expect(stats?.textContent).toContain(`(1.5, 0, 0)`)
    expect(stats?.textContent).toContain(`k: (1.05, 0, 0)`)
    // the BZ viewer is embedded without its own chrome, sized by the popup
    expect(popup.querySelector(`.brillouin-zone`)).not.toBeNull()
    expect(popup.querySelector(`.brillouin-zone .control-buttons`)?.children).toHaveLength(0)
    expect(popup.querySelector(`.bz-popup-close .close-btn`)).not.toBeNull()
    // anchored on the x axis at the tick's scaled x (clamped to half the default popup width
    // from the right edge), not at a rect captured on click
    const { x: tick_x, y: axis_y } = translate_of(labels[1].closest(`.tick`))
    expect(tick_x).toBeGreaterThan(400 - 160)
    expect(popup.style.left).toBe(`${400 - 160}px`)
    expect(popup.style.top).toBe(`${axis_y}px`)
    // the bottom arrow still points at the tick after the clamp shifted the popup left of it
    // (tick offset within the popup, capped 12px inside the rounded corners)
    const arrow_left = () =>
      Number(popup.querySelector<HTMLElement>(`.popup-arrow`)?.style.left.replace(`px`, ``))
    expect(arrow_left()).toBeCloseTo(Math.min(tick_x - (400 - 160) + 160, 320 - 12), 6)
    // the clicked label reads as pressed and is styled active; the other does not
    expect(labels[1].classList.contains(`active`)).toBe(true)
    expect(labels[1].getAttribute(`aria-pressed`)).toBe(`true`)
    expect(labels[0].getAttribute(`aria-pressed`)).toBe(`false`)

    // clicking another symmetry point re-targets the same popup
    await fire(labels[0], mouse(`click`))
    expect(document.querySelectorAll(`.bz-popup`)).toHaveLength(1)
    expect(document.querySelector(`.bz-popup-stats strong`)?.textContent).toBe(`Γ`)
    expect(labels[0].classList.contains(`active`)).toBe(true)
    expect(labels[1].classList.contains(`active`)).toBe(false)

    // the popup is anchored through the live x scale: a shift-drag pan by half the plot width
    // scrolls Γ (x=0) out of the view, hiding the popup; panning back restores it in place
    const svg = plot_svg()
    const { x: clip_x, width: clip_width } = clip_rect()
    const pan = (from_x: number, to_x: number) =>
      drag(svg, { shiftKey: true }, [from_x, 100], [to_x, 100])
    const mid = clip_x + clip_width / 2
    await pan(mid, mid - clip_width / 2)
    expect(document.querySelector(`.bz-popup`)).toBeNull()
    await pan(mid, mid + clip_width / 2)
    expect((await bz_popup()).style.left).toBe(`160px`)

    await fire(globalThis, new KeyboardEvent(`keydown`, { key: `Escape` }))
    expect(document.querySelector(`.bz-popup`)).toBeNull()
    expect(document.querySelector(`text.active`)).toBeNull()
  })

  it(`opens the popup from the keyboard and lets bz_popup_props extend without breaking close`, async () => {
    const on_close = vi.fn()
    await mount_plot({
      band_structs: { '': base_band_structure },
      structure: make_crystal(3, [[`Si`, [0, 0, 0]]]),
      bz_popup_props: { width: 200, on_close, style: `border: 1px solid red` },
    })
    await fire(tick_labels()[0], keydown(`Enter`))
    const popup = await bz_popup()
    expect(popup.querySelector(`.bz-popup-stats strong`)?.textContent).toBe(`Γ`)
    // Γ sits at the plot's left padding, so the caller's width sets the clamp; the caller's
    // style is appended to the anchor
    expect(popup.style.left).toBe(`100px`)
    expect(popup.style.border).toBe(`1px solid red`)
    expect(popup.querySelector(`.brillouin-zone`)?.getAttribute(`style`)).toContain(
      `--bz-width: 200px`,
    )

    // Bands still owns closing; the caller's on_close is notified
    popup.querySelector<HTMLButtonElement>(`.bz-popup-close .close-btn`)?.click()
    await tick()
    expect(document.querySelector(`.bz-popup`)).toBeNull()
    expect(on_close).toHaveBeenCalledOnce()
  })

  // offline, or a stale chunk after a redeploy: the tick deselects and a notice says why
  it(`closes the popup with a notice when its 3D zone fails to load`, async () => {
    vi.doMock(`#lib/brillouin/BrillouinZonePopup.svelte`, () => {
      throw new Error(`chunk offline`)
    })
    try {
      await mount_plot({
        band_structs: { '': { ...base_band_structure, recip_lattice: recip_lattice_a3 } },
      })
      const label = tick_labels()[1]
      await fire(label, mouse(`click`))
      await vi.waitFor(
        () =>
          expect(document.querySelector(`.bz-popup-error`)?.textContent).toContain(
            `failed to load`,
          ),
        lazy_import,
      )
      expect(document.querySelector(`.bz-popup`)).toBeNull()
      expect(label.getAttribute(`aria-pressed`)).toBe(`false`)
    } finally {
      vi.doUnmock(`#lib/brillouin/BrillouinZonePopup.svelte`)
    }
  })

  it(`centers the popup on a plot narrower than the popup instead of clamping past the edges`, async () => {
    // 240px plot vs the 320px default popup: clamp(tick_x, 160, 80) would flip its bounds
    const band_structs = { '': { ...base_band_structure, recip_lattice: recip_lattice_a3 } }
    await mount_plot({ band_structs }, 240)
    await fire(tick_labels()[1], mouse(`click`))
    expect((await bz_popup()).style.left).toBe(`120px`)
  })
})
