import PhaseLadder from '#lib/phase-diagram/PhaseLadder.svelte'
import {
  ladder_bands,
  ladder_errors,
  ladder_extent,
  missing_transitions,
  pt_ladder_row,
  transition_delta,
  type LadderHover,
  type LadderRow,
  type LadderTransition,
} from '#lib/phase-diagram/phase-ladder.ts'
import type { Vec2 } from '#lib/math.ts'
import type { PtPhaseDiagramData } from '#lib/phase-diagram/pressure-temperature/types.ts'
import type { TempUnit } from '#lib/phase-diagram/types.ts'
import { LIQUID_COLOR } from '#lib/phase-diagram/utils.ts'
import { element_ladders, iron_pt_model } from '#site/phase-diagrams/phase-ladder.ts'
import {
  iron_pt_diagram,
  water_pt_diagram,
} from '#site/phase-diagrams/pressure-temperature.ts'
import { type ComponentProps, tick } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { export_via_pane, keydown, mount_sized, mouse } from '../setup.ts'

const [ti, , sn] = element_ladders
const row_of = ({ rows }: { rows: LadderRow[] }, label: string): LadderRow => {
  const row = rows.find((entry) => entry.label === label)
  if (!row) throw new Error(`no row ${label}`)
  return row
}

const mount_ladder = (
  props: Partial<ComponentProps<typeof PhaseLadder>> = {},
  width = 640,
): Promise<HTMLElement> =>
  mount_sized(
    PhaseLadder,
    { rows: ti.rows, phases: ti.phases, ...props },
    { selector: `.phase-ladder`, width, height: 300 },
  )
const row_el = (wrapper: HTMLElement, label: string): Element => {
  const row = wrapper.querySelector(`.ladder-row[data-row="${label}"]`)
  if (!row) throw new Error(`row ${label} not rendered`)
  return row
}
const band_phases = (wrapper: HTMLElement, label: string): (string | null)[] =>
  [...row_el(wrapper, label).querySelectorAll(`.band`)].map((band) =>
    band.getAttribute(`data-phase`),
  )
// happy-dom's getBoundingClientRect is all zeros, so client coords are SVG pixels
const hover_at = async (wrapper: HTMLElement, clientX: number, clientY: number) => {
  wrapper.querySelector(`svg`)?.dispatchEvent(mouse(`mousemove`, { clientX, clientY }))
  await tick()
}
const attr = (el: Element | null | undefined, name: string) => Number(el?.getAttribute(name))
// Pointer on a row's tick into phase `to`, at the band's vertical middle
const hover_tick = async (wrapper: HTMLElement, label: string, to: string) => {
  const row = row_el(wrapper, label)
  const tick_x = attr(row.querySelector(`.transition[data-to="${to}"] line`), `x1`)
  const band = row.querySelector(`.band`)
  await hover_at(wrapper, tick_x, attr(band, `y`) + attr(band, `height`) / 2)
}
const hover_band = async (wrapper: HTMLElement, label: string, phase: string) => {
  const band = row_el(wrapper, label).querySelector(`.band[data-phase="${phase}"]`)
  const [left, width] = [attr(band, `x`), attr(band, `width`)]
  await hover_at(wrapper, left + width / 2, attr(band, `y`) + attr(band, `height`) / 2)
}
const tooltip_text = (wrapper: HTMLElement) =>
  wrapper.querySelector(`.plot-tooltip`)?.textContent?.replaceAll(/\s+/g, ` `) ?? null

describe(`ladder_bands`, () => {
  // oxfmt-ignore
  test.each([
    [`full sequence`, row_of(ti, `Experiment`), [[`alpha`, -Infinity, 1155, false], [`beta`, 1155, 1941, false], [`liquid`, 1941, Infinity, false]]],
    [`unknown first phase`, row_of(ti, `Model D (synthetic)`), [[null, -Infinity, 1880, true], [`liquid`, 1880, Infinity, false]]],
    [`lower bound`, row_of(ti, `Model C (synthetic)`), [[`alpha`, -Infinity, 1190, false], [`beta`, 1190, 2150, false], [`liquid`, 2150, Infinity, true]]],
    [`no transitions`, { label: `empty`, transitions: [] }, [[null, -Infinity, Infinity, true]]],
  ] satisfies [string, LadderRow, [string | null, number, number, boolean][]][])(
    `%s`,
    (_label, row, expected) => {
      const bands = ladder_bands(row)
      expect(bands.map(({ phase, start, end, unknown }) => [phase, start, end, unknown])).toStrictEqual(
        expected,
      )
      // each band is bounded by the transitions at its ends
      for (const { start, end, below, above } of bands) {
        expect(below?.temperature ?? -Infinity).toBe(start)
        expect(above?.temperature ?? Infinity).toBe(end)
      }
    },
  )
})

describe(`ladder_errors`, () => {
  const row = (transitions: LadderRow[`transitions`], label = `bad`): LadderRow => ({
    label,
    transitions,
  })
  // oxfmt-ignore
  test.each([
    [`out of order`, [row([{ from: `a`, to: `b`, temperature: 900 }, { from: `b`, to: `c`, temperature: 800 }])], `row 'bad' transition 1 (b → c) at 800 must be above the previous one at 900`],
    [`broken continuity`, [row([{ from: `a`, to: `b`, temperature: 800 }, { from: `c`, to: `d`, temperature: 900 }])], `row 'bad' transition 1 (c → d) must start from the previous transition's phase 'b'`],
    [`unknown phase mid-row`, [row([{ from: `a`, to: `b`, temperature: 800 }, { to: `c`, temperature: 900 }])], `row 'bad' transition 1 (? → c) must start from the previous transition's phase 'b'`],
    [`early lower bound`, [row([{ from: `a`, to: `b`, temperature: 800, lower_bound: true }, { from: `b`, to: `c`, temperature: 900 }])], `row 'bad' transition 0 (a → b) is a lower bound, which only the last transition can be`],
    [`self transition`, [row([{ from: `a`, to: `a`, temperature: 800 }])], `row 'bad' transition 0 (a → a) goes from a phase to itself`],
    [`negative uncertainty`, [row([{ from: `a`, to: `b`, temperature: 800, uncertainty: -1 }])], `row 'bad' transition 0 (a → b) uncertainty must be finite and non-negative`],
    [`non-finite temperature`, [row([{ from: `a`, to: `b`, temperature: Number.NaN }])], `row 'bad' transition 0 (a → b) temperature must be finite`],
    [`duplicate label`, [row([]), row([])], `duplicate row label 'bad'`],
    [`empty label`, [row([], ``)], `every row needs a non-empty label`],
  ] satisfies [string, LadderRow[], string][])(`%s`, (_label, rows, message) => {
    expect(ladder_errors(rows)).toStrictEqual([message])
  })
})

describe(`transition_delta`, () => {
  const ti_exp = row_of(ti, `Experiment`)
  const one = (transition: LadderTransition): LadderRow => ({
    label: `m`,
    transitions: [transition],
  })
  // a → b → a → b → liquid: entries into one phase pair in order, nearest in temperature
  const re_entrant = (temps: number[]): LadderRow => ({
    label: `re-entrant`,
    transitions: [`b`, `a`, `b`, `liquid`].map((to, idx) => ({
      from: idx % 2 ? `b` : `a`,
      to,
      temperature: temps[idx],
    })),
  })
  // Δ is model - reference, matched by the phase entered; sigmas combine in quadrature with
  // an omitted one counting as 0 (exact arithmetic on these inputs up to f64 round-off)
  // oxfmt-ignore
  test.each([
    [`early melting`, one({ from: `beta`, to: `liquid`, temperature: 1928, uncertainty: 20 }), 0, ti_exp, { delta: -13, sigma: 20, bound: null, from_differs: false }],
    [`wrong solid melts`, one({ from: `alpha`, to: `liquid`, temperature: 612, uncertainty: 18 }), 0, row_of(sn, `Experiment`), { delta: 612 - 505.08, sigma: 18, bound: null, from_differs: true }],
    [`both sigmas`, one({ from: `alpha`, to: `beta`, temperature: 1160, uncertainty: 3 }), 0, one({ from: `alpha`, to: `beta`, temperature: 1155, uncertainty: 4 }), { delta: 5, sigma: 5, bound: null, from_differs: false }],
    [`lower bound`, one({ from: `beta`, to: `liquid`, temperature: 2150, lower_bound: true }), 0, ti_exp, { delta: 209, sigma: null, bound: `lower`, from_differs: false }],
    [`reference lower bound`, one({ from: `beta`, to: `liquid`, temperature: 1900 }), 0, one({ from: `beta`, to: `liquid`, temperature: 2000, lower_bound: true }), { delta: -100, sigma: null, bound: `upper`, from_differs: false }],
    [`both lower bounds`, one({ from: `beta`, to: `liquid`, temperature: 2100, lower_bound: true }), 0, one({ from: `beta`, to: `liquid`, temperature: 2000, lower_bound: true }), { delta: null, sigma: null, bound: null, from_differs: false }],
    [`re-entered phase`, re_entrant([110, 190, 320, 390]), 2, re_entrant([100, 200, 300, 400]), { delta: 20, reference: { temperature: 300 } }],
    [`no reference transition into the phase`, one({ from: `beta`, to: `gas`, temperature: 3500 }), 0, ti_exp, null],
    [`no reference transition into a re-entered phase`, re_entrant([110, 190, 320, 390]), 2, ti_exp, null],
    // noisy bcc ⇄ fcc flips: entries into b at 1000 and 1200 vs the reference's 1185 pair 1200
    // with it, whichever side has the extra entry, and leave 1000 unmatched
    [`a later flip nearer the reference`, re_entrant([1000, 1100, 1200, 1800]), 2, one({ from: `a`, to: `b`, temperature: 1185 }), { delta: 15, reference: { temperature: 1185 } }],
    [`an earlier flip farther from the reference`, re_entrant([1000, 1100, 1200, 1800]), 0, one({ from: `a`, to: `b`, temperature: 1185 }), null],
    [`a lone entry vs a noisy reference`, one({ from: `a`, to: `b`, temperature: 1185 }), 0, re_entrant([1000, 1100, 1200, 1800]), { delta: -15, reference: { temperature: 1200 } }],
  ] satisfies [string, LadderRow, number, LadderRow, object | null][])(`%s`, (_label, row, idx, reference, expected) => {
    const result = transition_delta(row, idx, reference)
    if (expected === null) expect(result).toBeNull()
    else expect(result).toMatchObject({ reference: { to: row.transitions[idx].to }, ...expected })
  })

  // a row entering b once and never a misses the reference's b → a and 2nd a → b (the missed α →
  // β and unknown ranges are covered by the band tooltips below)
  test(`missing_transitions counts re-entries`, () => {
    const row: LadderRow = {
      label: `x`,
      transitions: [
        { from: `a`, to: `b`, temperature: 110 },
        { from: `b`, to: `liquid`, temperature: 390 },
      ],
    }
    const missing = missing_transitions(row, re_entrant([100, 200, 300, 400]))
    expect(missing.map(({ temperature }) => temperature)).toStrictEqual([200, 300])
    // a reference flipping into b at 1000 and 1200: the row's b at 1185 takes 1200, so 1000 is
    // the missed one (with a, never entered, and the liquid above the row's known b)
    const flips = missing_transitions(
      { label: `y`, transitions: [{ from: `a`, to: `b`, temperature: 1185 }] },
      re_entrant([1000, 1100, 1200, 1800]),
    )
    expect(flips.map(({ temperature }) => temperature)).toStrictEqual([1000, 1100, 1800])
  })
})

// Padded in K, uncertainties ignored: Ti 1108 (Model A) .. 2150 (Model C's bound), span 1042 ->
// pad max(125.04, 215) = 215; 1811 K (± 5000 K left out): pad 181.1 in either unit; -273 °C =
// 0.15 K: pad 1, clamped at -273.15 °C. Exact up to f64 round-off (~1e-13).
const x_rows = (temperature: number, uncertainty = 0): LadderRow[] => [
  { label: `x`, transitions: [{ to: `b`, temperature, uncertainty }] },
]
// oxfmt-ignore
test.each([
  [ti.rows, `K`, [1108 - 215, 2150 + 215]],
  [x_rows(1811, 5000), `K`, [1629.9, 1992.1]],
  [x_rows(1811 - 273.15), `°C`, [1629.9 - 273.15, 1992.1 - 273.15]],
  [x_rows(-273), `°C`, [-273.15, -272]],
  [[{ label: `x`, transitions: [] }], `K`, null],
] satisfies [LadderRow[], TempUnit, number[] | null][])(`ladder_extent %# in %s`, (rows, unit, expected) => {
  const extent = ladder_extent(rows, unit)
  if (expected === null) expect(extent).toBeNull()
  else expected.forEach((value, idx) => expect(extent?.[idx]).toBeCloseTo(value, 10))
})

test(`takes the endpoints of long sorted rows and skips empty rows`, () => {
  const transitions = Array.from({ length: 200_001 }, (_, idx) => ({
    temperature: idx + 1,
    to: idx % 2 ? `b` : `a`,
  }))
  const rows = [
    { label: `empty`, transitions: [] },
    { label: `long`, transitions },
    ...x_rows(250_001),
  ]
  expect(ladder_extent(rows, `K`)).toStrictEqual([0, 280_001])
})

describe(`pt_ladder_row`, () => {
  // The iron demo's 0 GPa ends: α|γ at 1185 K (sigma_t 12), γ|δ at 1667 K (15), δ|L at 1811 K
  // (20), the vertices themselves, so exact
  test(`cuts the iron diagram at 0 GPa into the 1-atm sequence`, () => {
    expect(pt_ladder_row(iron_pt_diagram, 0)).toStrictEqual({
      label: `Fe (illustrative)`,
      transitions: [
        { from: `alpha`, to: `gamma`, temperature: 1185, uncertainty: 12 },
        { from: `gamma`, to: `delta`, temperature: 1667, uncertainty: 15 },
        { from: `delta`, to: `liquid`, temperature: 1811, uncertainty: 20 },
      ],
    })
    // the cut spans the data, not its plotted temperature_range
    const zoomed: PtPhaseDiagramData = { ...iron_pt_diagram, temperature_range: [300, 1700] }
    expect(pt_ladder_row(zoomed, 0)).toStrictEqual(pt_ladder_row(iron_pt_diagram, 0))
  })

  // At a triple point three boundaries cross the isobar at one T: they merge into one
  // transition into the phase above. Expected T are the triple points.
  // oxfmt-ignore
  test.each([
    [5.2, [[`alpha`, `gamma`], [`gamma`, `liquid`]], 1, 1991],
    [10.5, [[`alpha`, `gamma`], [`gamma`, `liquid`]], 0, 770],
    [90, [[`epsilon`, `liquid`]], 0, 2950],
  ] as const)(`a cut through a triple point at %s GPa merges its crossings`, (pressure, steps, idx, temp) => {
    const row = pt_ladder_row(iron_pt_diagram, pressure)
    expect(row.transitions.map(({ from, to }) => [from, to])).toStrictEqual(steps)
    expect(row.transitions[idx].temperature).toBe(temp)
    expect(ladder_errors([row])).toStrictEqual([])
  })

  test(`interior crossings interpolate T and take sigma_p's T shift where it's larger`, () => {
    // α|ε at 12 GPa: T = 500 (up to f64 round-off) with sigma_p 0.7333 GPa, which moves the
    // line to 12.7333 GPa on its 200 K/GPa segment toward 13 GPa
    const [alpha_eps, eps_gamma] = pt_ladder_row(iron_pt_diagram, 12).transitions
    expect(alpha_eps.temperature).toBeCloseTo(500, 9)
    expect(alpha_eps.uncertainty).toBeCloseTo(146.6667, 4)
    expect(eps_gamma.temperature).toBeCloseTo(821.7358, 4)
    expect(eps_gamma.uncertainty).toBeCloseTo(38.1698, 4)
  })

  // One boundary from T = 0 to 1000 K between `left` and `right` phases. The cut's sigma is
  // the larger of sigma_t and how far T moves along the line until it is sigma_p from the
  // isobar: sigma_p·|dT/dP| on a straight line, bounded by the line's ends on a near-vertical
  // one (the old sigma_p·|dT/dP| rule gave 0.5 GPa · 5e5 K/GPa = 250000 K there), following a
  // kink (old: 50 K from the shallow segment alone). Each equals the half-width of the
  // diagram's uncertainty band where the isobar cuts it (measured with uncertainty_band).
  const split = (points: Vec2[], sigmas: { sigma_t?: number[]; sigma_p?: number[] }) => ({
    phases: [{ id: `left` }, { id: `right` }],
    boundaries: [
      { id: `line`, phases: [`left`, `right`] as [string, string], points, ...sigmas },
    ],
    regions: [
      { phase: `left`, vertices: [[0, 0], ...points, [0, 1000]] as Vec2[] },
      { phase: `right`, vertices: [...points, [10, 1000], [10, 0]] as Vec2[] },
    ],
  })
  // oxfmt-ignore
  test.each([
    [`straight line, 250 K/GPa`, [[2, 0], [6, 1000]], { sigma_p: [0.4, 0.4] }, 4, 500, 100],
    [`straight line, sigma_t larger`, [[2, 0], [6, 1000]], { sigma_p: [0.4, 0.4], sigma_t: [150, 150] }, 4, 500, 150],
    [`straight line, sigma_t smaller`, [[2, 0], [6, 1000]], { sigma_p: [0.4, 0.4], sigma_t: [30, 30] }, 4, 500, 100],
    [`near-horizontal line, 25 K/GPa`, [[1, 400], [9, 600]], { sigma_p: [2, 2] }, 5, 500, 50],
    [`near-vertical line, 5e5 K/GPa`, [[4.999, 0], [5.001, 1000]], { sigma_p: [0.5, 0.5] }, 5, 500, 500],
    [`near-vertical line with sigma_t`, [[4.999, 0], [5.001, 1000]], { sigma_p: [0.5, 0.5], sigma_t: [40, 40] }, 5, 500, 500],
    [`kink, 50 then 1000 K/GPa`, [[2, 0], [4, 100], [5, 1100]], { sigma_p: [1, 1, 1] }, 3.5, 75, 525],
    [`kink vertex`, [[2, 0], [4, 100], [5, 1100]], { sigma_p: [1, 1, 1] }, 4, 100, 1000],
    [`sigma_p interpolated along the line`, [[2, 0], [6, 1000]], { sigma_p: [0.2, 0.6] }, 4, 500, 100],
  ] satisfies [string, Vec2[], { sigma_t?: number[]; sigma_p?: number[] }, number, number, number][])(
    `sigma of a cut through a %s`,
    (_label, points, sigmas, pressure, temperature, sigma) => {
      const [transition, ...rest] = pt_ladder_row(split(points, sigmas), pressure).transitions
      expect(rest).toStrictEqual([])
      // exact up to f64 round-off in the interpolation (~1e-13 K)
      expect(transition.temperature).toBeCloseTo(temperature, 9)
      expect(transition.uncertainty).toBeCloseTo(sigma, 9)
    },
  )

  test(`temperatures convert to temperature_unit, sigmas without the offset`, () => {
    const { label, transitions } = pt_ladder_row(iron_pt_diagram, 0, {
      label: `Fe °C`,
      temperature_unit: `°C`,
    })
    expect(label).toBe(`Fe °C`)
    // 1185 K - 273.15 = 911.85 up to f64 round-off
    expect(transitions[0].temperature).toBeCloseTo(911.85, 9)
    expect(transitions.map(({ uncertainty }) => uncertainty)).toStrictEqual([12, 15, 20])
  })

  test(`a high-pressure cut and explicit water regions give consistent sequences`, () => {
    const iron_50 = pt_ladder_row(iron_pt_diagram, 50, { label: `Fe 50 GPa` })
    expect(iron_50.transitions.map(({ from, to }) => [from, to])).toStrictEqual([
      [`epsilon`, `gamma`],
      [`gamma`, `liquid`],
    ])
    expect(ladder_errors([iron_50])).toStrictEqual([])
    // the shifted model's α|ε crossing (286 K) lies below its inherited 300 K window
    expect(pt_ladder_row(iron_pt_model, 12.75).transitions.map(({ to }) => to)).toStrictEqual([
      `epsilon`,
      `gamma`,
      `liquid`,
    ])
    const water = pt_ladder_row(water_pt_diagram, 101_325)
    expect(water.transitions.map(({ from, to }) => [from, to])).toStrictEqual([
      [`ice-ih`, `liquid`],
      [`liquid`, `vapor`],
    ])
    // melting line T = 273.16 K - 7.4e-8 K/Pa P sampled at 0.01 K: linear interpolation of the
    // rounded samples lands within 0.01 K of 273.1525 K
    expect(Math.abs(water.transitions[0].temperature - 273.1525)).toBeLessThan(0.01)
  })

  const [first, ...rest] = iron_pt_diagram.boundaries
  // oxfmt-ignore
  test.each([
    [`invalid data`, { ...iron_pt_diagram, boundaries: [{ ...first, sigma_t: [1] }, ...rest] }, 1, /^Invalid P-T diagram: /],
    [`pressure outside the diagram`, iron_pt_diagram, 200, `pressure 200 is outside the diagram's range [0, 150]`],
    [`regions missing the isobar`, { ...iron_pt_diagram, regions: [] }, 0, /^no phase region at P = 0, T = [\d.]+; pass explicit regions$/],
    // α below 1500 K, liquid above: the α→liquid step falls on γ|δ at 1667 K
    [`regions at odds with the boundaries`, { ...iron_pt_diagram, regions: [{ phase: `alpha`, vertices: [[0, 0], [150, 0], [150, 1500], [0, 1500]] }, { phase: `liquid`, vertices: [[0, 1500], [150, 1500], [150, 1e4], [0, 1e4]] }] }, 0, `boundary gamma|delta at T = 1667 doesn't separate the phases on either side (alpha, liquid)`],
  ] satisfies [string, PtPhaseDiagramData, number, string | RegExp][])(`%s throws`, (_label, data, pressure, message) => {
    expect(() => pt_ladder_row(data, pressure)).toThrow(message)
  })
})

describe(`PhaseLadder`, () => {
  test(`renders rows of bands, ticks, guides, hatched unknowns and ≥ bounds`, async () => {
    const wrapper = await mount_ladder()
    expect(wrapper.querySelectorAll(`.ladder-row`)).toHaveLength(5)
    expect(band_phases(wrapper, `Experiment`)).toStrictEqual([`alpha`, `beta`, `liquid`])
    expect(band_phases(wrapper, `Model B (synthetic)`)).toStrictEqual([`alpha`, `liquid`])
    expect(row_el(wrapper, `Experiment`).classList.contains(`reference`)).toBe(true)
    // one dashed guide per experimental transition, at its tick's x
    const guides = [...wrapper.querySelectorAll(`.reference-lines line`)]
    const ticks = [...row_el(wrapper, `Experiment`).querySelectorAll(`.transition line`)]
    expect(guides.map((line) => attr(line, `x1`))).toStrictEqual(
      ticks.map((line) => attr(line, `x1`)),
    )
    // error bars only where a transition has an uncertainty
    expect(row_el(wrapper, `Experiment`).querySelectorAll(`.error-bar`)).toHaveLength(0)
    expect(row_el(wrapper, `Model A (synthetic)`).querySelectorAll(`.error-bar`)).toHaveLength(
      2,
    )
    expect(
      row_el(wrapper, `Model B (synthetic)`).querySelector(`.flag`)?.textContent,
    ).toContain(`⚠ misses α → β`)
    expect(row_el(wrapper, `Experiment`).getAttribute(`aria-label`)).toBe(
      `Experiment: α-Ti up to 1155 K, β-Ti up to 1941 K, Liquid`,
    )
    expect(wrapper.querySelector(`.status-message`)).toBeNull()
    // every phase keeps one color across rows, the liquid the palette's
    const fills = (phase: string) =>
      new Set(
        [...wrapper.querySelectorAll(`.band[data-phase="${phase}"]`)].map((band) =>
          band.getAttribute(`fill`),
        ),
      )
    expect([...fills(`liquid`)]).toStrictEqual([LIQUID_COLOR])
    const [alpha, beta] = [fills(`alpha`), fills(`beta`)]
    expect([alpha.size, beta.size, new Set([...alpha, ...beta]).size]).toStrictEqual([1, 1, 2])
    // unknown ranges are hatched and a lower bound draws ≥
    const model_d = row_el(wrapper, `Model D (synthetic)`)
    expect(band_phases(wrapper, `Model D (synthetic)`)).toStrictEqual([`unknown`, `liquid`])
    expect(model_d.querySelector(`.band[data-phase="unknown"]`)?.classList).toContain(
      `unknown`,
    )
    expect(model_d.querySelectorAll(`.hatched`)).toHaveLength(1)
    const model_c = row_el(wrapper, `Model C (synthetic)`)
    expect(model_c.querySelector(`.band[data-phase="liquid"]`)?.classList).toContain(`unknown`)
    expect(
      model_c.querySelector(`.transition[data-to="liquid"] .bound-marker`)?.textContent,
    ).toBe(`≥`)
    expect(wrapper.querySelectorAll(`.bound-marker`)).toHaveLength(1)
    expect(wrapper.querySelectorAll(`.hatched`)).toHaveLength(2)
    // labels only where the phase is known (and fits)
    expect(model_d.querySelectorAll(`.phase-label`)).toHaveLength(1)
  })

  test(`exports images and its rows with their unit as JSON`, async () => {
    const on_export = vi.fn()
    const wrapper = await mount_ladder({ temperature_unit: `°C`, on_export })
    const result = await export_via_pane(on_export, `JSON`, wrapper)
    expect(result.offered).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `JSON`])
    expect(result.filename).toBe(`phase-ladder.json`)
    expect(JSON.parse(String(result.data))).toStrictEqual({
      temperature_unit: `°C`,
      rows: ti.rows,
    })
    // closed again: an open pane's Escape handler would outlive this test
    wrapper.querySelector<HTMLButtonElement>(`button.export-toggle`)?.click()
  })

  test(`transition tooltip shows T ± σ, Δ vs experiment and a wrong-solid note`, async () => {
    const on_hover = vi.fn<(info: LadderHover | null) => void>()
    // mounted unspread so props.rows stays reactive
    const props = $state({ rows: sn.rows, phases: sn.phases, on_hover })
    const wrapper = await mount_sized(PhaseLadder, props, {
      selector: `.phase-ladder`,
      width: 640,
    })
    await hover_tick(wrapper, `Model A (synthetic)`, `liquid`)
    const info = on_hover.mock.lastCall?.[0]
    expect(info?.transition?.temperature).toBe(612)
    // 612 - 505.08 = 106.92 up to f64 round-off (~1e-13)
    expect(info?.delta?.delta).toBeCloseTo(106.92, 9)
    expect(info?.delta?.from_differs).toBe(true)
    expect(info?.missing.map(({ to }) => to)).toStrictEqual([`beta`])
    // the pointer position counts from the svg's corner: the tooltip is placed in the box
    // holding the svg, not in the root, whose padding would shift it off the pointer
    const frame = wrapper.querySelector(`.plot-tooltip`)?.parentElement
    expect(frame).toBe(wrapper.querySelector(`svg`)?.parentElement)
    expect(frame).not.toBe(wrapper)
    expect(frame?.style.position).toBe(`relative`)
    const text = tooltip_text(wrapper) ?? ``
    for (const part of [
      `Model A (synthetic)`,
      `⚠ melts from wrong solid`,
      `α-Sn → Liquid`,
      `612 K ± 18`,
      `Δ vs Experiment`,
      `+106.9 K ± 18`,
      `Experiment enters Liquid from β-Sn`,
      `± 1σ standard error`,
      `Missing vs Experiment: α-Sn → β-Sn (286 K)`,
    ]) {
      expect(text).toContain(part)
    }
    // the transition's phases (and the note's) keyed to their bands' fills
    const keys = [...wrapper.querySelectorAll<HTMLElement>(`.plot-tooltip .color-key`)].map(
      (key) => [key.textContent?.trim(), key.style.getPropertyValue(`--key-color`)],
    )
    const fill_of = (phase: string) =>
      wrapper.querySelector(`.band[data-phase="${phase}"]`)?.getAttribute(`fill`)
    expect(keys).toStrictEqual([
      [`α-Sn`, fill_of(`alpha`)],
      [`Liquid`, LIQUID_COLOR],
      [`Liquid`, LIQUID_COLOR],
      [`β-Sn`, fill_of(`beta`)],
    ])
    expect(
      row_el(wrapper, `Model A (synthetic)`).querySelector(`.transition.lit`),
    ).not.toBeNull()
    await hover_at(wrapper, 2, 2) // left of the bands
    expect(on_hover).toHaveBeenLastCalledWith(null)
    expect(tooltip_text(wrapper)).toBeNull()
    // new rows drop the hover and tell on_hover
    await hover_tick(wrapper, `Model A (synthetic)`, `liquid`)
    expect(on_hover.mock.lastCall?.[0]).not.toBeNull()
    props.rows = sn.rows.slice(0, 2)
    await tick()
    expect(on_hover).toHaveBeenLastCalledWith(null)
    expect(tooltip_text(wrapper)).toBeNull()
  })

  // oxfmt-ignore
  test.each([
    [`lower bound`, `Model C (synthetic)`, `liquid`, 1, [`≥ 2150 K`, `≥ +209 K`]],
    [`n_sigma=0 hides errors`, `Model A (synthetic)`, `beta`, 0, [`1108 K`, `−47 K`]],
    [`n_sigma=2 doubles both errors`, `Model A (synthetic)`, `beta`, 2, [`1108 K ± 30`, `−47 K ± 30`, `± 2σ standard error`]],
  ] as const)(`tooltip of a %s`, async (_label, row, to, n_sigma, parts) => {
    const wrapper = await mount_ladder({ n_sigma })
    await hover_tick(wrapper, row, to)
    const text = tooltip_text(wrapper) ?? ``
    for (const part of parts) expect(text).toContain(part)
    if (n_sigma === 0) expect(text).not.toContain(`±`)
  })

  test(`focusing a transition tick shows its tooltip; the tick names T and Δ`, async () => {
    const on_hover = vi.fn<(info: LadderHover | null) => void>()
    const wrapper = await mount_ladder({ on_hover })
    const tick_el = row_el(wrapper, `Model C (synthetic)`).querySelector<SVGGElement>(
      `.transition[data-to="liquid"]`,
    )
    expect(tick_el?.getAttribute(`aria-label`)).toBe(
      `Model C (synthetic): β-Ti → Liquid at ≥ 2150 K, Δ vs Experiment ≥ +209 K`,
    )
    tick_el?.dispatchEvent(new FocusEvent(`focus`))
    await tick()
    expect(on_hover.mock.lastCall?.[0]?.transition?.temperature).toBe(2150)
    expect(tooltip_text(wrapper)).toContain(`≥ +209 K`)
    // the focused tick becomes the ladder's one tab stop
    expect(tick_el?.getAttribute(`tabindex`)).toBe(`0`)
    expect(wrapper.querySelectorAll(`svg [tabindex="0"]`)).toHaveLength(1)
    tick_el?.dispatchEvent(new FocusEvent(`blur`))
    await tick()
    expect(tooltip_text(wrapper)).toBeNull()
  })

  // Ti ticks as [row-tick]: Experiment 1155 1941 | A 1108 1928 | B 1790 | C 1190 ≥2150 | D 1880.
  // Up/down land on the tick nearest in temperature (B's 1790: C's 2150 is 360 away, 1190 600),
  // skipping rows with no tick in the window (1000-1850 K hides D's 1880 K).
  // oxfmt-ignore
  test.each([
    [undefined, [[`ArrowRight`, `0-1`], [`ArrowRight`, `0-1`], [`ArrowDown`, `1-1`], [`ArrowDown`, `2-0`], [`ArrowDown`, `3-1`], [`Home`, `3-0`], [`End`, `3-1`], [`ArrowUp`, `2-0`], [`ArrowLeft`, `2-0`], [`ctrl+End`, `4-0`], [`ArrowDown`, `4-0`], [`ctrl+Home`, `0-0`], [`ArrowUp`, `0-0`]]],
    [[1000, 1850], [[`End`, `0-0`], [`ArrowDown`, `1-0`], [`ArrowDown`, `2-0`], [`ArrowDown`, `3-0`], [`ArrowDown`, `3-0`], [`ctrl+End`, `3-0`], [`ArrowUp`, `2-0`]]],
  ] satisfies [Vec2 | undefined, [string, string][]][])(
    `ticks are one tab stop that arrow keys and Home/End move (window %j)`,
    async (temperature_range, steps) => {
      const wrapper = await mount_ladder({ temperature_range })
      const stops = () => wrapper.querySelectorAll(`svg [tabindex="0"]`)
      expect(stops()).toHaveLength(1)
      expect(stops()[0].getAttribute(`data-tick`)).toBe(`0-0`)
      const n_ticks = wrapper.querySelectorAll(`.transition`).length
      expect(wrapper.querySelectorAll(`.transition[tabindex="-1"]`)).toHaveLength(n_ticks - 1)
      ;(stops()[0] as SVGGElement).focus()
      await tick()
      for (const [key, expected] of steps) {
        const [mod, name] = key.includes(`+`) ? key.split(`+`) : [``, key]
        document.activeElement?.dispatchEvent(keydown(name, { ctrlKey: mod === `ctrl` }))
        await tick()
        expect([key, document.activeElement?.getAttribute(`data-tick`)]).toStrictEqual([key, expected])
        expect([...stops()].map((el) => el.getAttribute(`data-tick`))).toStrictEqual([expected])
        // the focused tick's tooltip names its row and temperature
        const [row_idx, idx] = expected.split(`-`).map(Number)
        const { label, transitions } = ti.rows[row_idx]
        expect(tooltip_text(wrapper)).toContain(label)
        expect(tooltip_text(wrapper)).toContain(`${transitions[idx].temperature} K`)
      }
      // Escape hides the tooltip, focus stays
      document.activeElement?.dispatchEvent(keydown(`Escape`))
      await tick()
      expect(tooltip_text(wrapper)).toBeNull()
      expect(document.activeElement?.getAttribute(`data-tick`)).toBe(steps.at(-1)?.[1])
    },
  )

  // Missing: reference transitions into phases the row never enters, none for the reference
  // oxfmt-ignore
  test.each([
    [`Model A (synthetic)`, `alpha`, [`α-Ti`, `hcp`, `below 1108 K`], false],
    [`Model B (synthetic)`, `alpha`, [`α-Ti`, `below 1790 K`, `Missing vs Experiment: α-Ti → β-Ti (1155 K)`], true],
    // α → β at 1155 K falls in Model D's unknown range: not missing
    [`Model D (synthetic)`, `unknown`, [`Unknown phase`, `below 1880 K`], false],
    [`Model C (synthetic)`, `liquid`, [`Unknown (Liquid expected)`, `≥ 2150 K, phase unknown`], false],
    [`Experiment`, `beta`, [`β-Ti`, `bcc`, `1155 – 1941 K`], false],
  ] as const)(`band tooltip of %s %s`, async (row, phase, parts, has_missing) => {
    const wrapper = await mount_ladder()
    await hover_band(wrapper, row, phase)
    const text = tooltip_text(wrapper) ?? ``
    for (const part of parts) expect(text).toContain(part)
    expect(text.includes(`Missing vs`)).toBe(has_missing)
    expect(text).not.toContain(`Δ vs`)
    expect(row_el(wrapper, row).querySelector(`.band.lit`)?.getAttribute(`data-phase`)).toBe(phase)
  })

  // oxfmt-ignore
  test.each([
    [`out-of-order transitions`, { rows: [{ label: `x`, transitions: [{ from: `a`, to: `b`, temperature: 900 }, { from: `b`, to: `c`, temperature: 800 }] }], phases: undefined }, `Invalid phase ladder: row 'x' transition 1 (b → c) at 800 must be above the previous one at 900`],
    [`unknown phase`, { phases: ti.phases.slice(0, 2) }, `Invalid phase ladder: row 'Experiment' references unknown phase 'liquid' (+4 more)`],
    [`bad reference row`, { reference_row: 7 }, `Invalid phase ladder: reference_row 7 is not a row index (0 to 4)`],
    [`negative n_sigma`, { n_sigma: -1 }, `Invalid phase ladder: n_sigma must be finite and non-negative, got -1`],
    [`reversed temperature_range`, { temperature_range: [2000, 1000] }, `Invalid phase ladder: temperature_range must be [min, max] with min < max, got [2000,1000]`],
    [`no transitions or range`, { rows: [{ label: `x`, transitions: [] }], phases: undefined }, `Invalid phase ladder: no row has a transition: pass temperature_range`],
  ] satisfies [string, Partial<ComponentProps<typeof PhaseLadder>>, string][])(
    `%s shows an error and draws nothing`,
    async (_label, props, message) => {
      const wrapper = await mount_ladder(props)
      expect(wrapper.querySelector(`.status-message.error`)?.textContent?.trim()).toBe(message)
      expect(wrapper.querySelector(`svg`)).toBeNull() // no chart, no export button
    },
  )

  test(`reference_row null drops Δ and guides; narrow widths put labels above bands`, async () => {
    const wrapper = await mount_ladder(
      { reference_row: null, temperature_range: [1100, 2400] },
      360,
    )
    expect(wrapper.querySelectorAll(`.reference-lines line`)).toHaveLength(0)
    // Model A's α → β bar (1108 ± 15) runs past the window's 1100 K: no cap on that end
    const caps = (to: string) =>
      row_el(wrapper, `Model A (synthetic)`)
        .querySelector(`.transition[data-to="${to}"] .error-bar`)
        ?.getAttribute(`d`)
        ?.match(/v8/g)?.length
    expect([caps(`beta`), caps(`liquid`)]).toStrictEqual([1, 2])
    // no gutter: labels start at the plot's left edge, above their band
    const row = row_el(wrapper, `Model B (synthetic)`)
    const label = row.querySelector(`.row-label`)
    expect(label?.getAttribute(`text-anchor`)).toBeNull()
    expect(attr(label, `y`)).toBeLessThan(attr(row.querySelector(`.band`), `y`))
    expect(label?.textContent).toContain(`Model B (synthetic) · ⚠ misses α → β`)
    await hover_tick(wrapper, `Model B (synthetic)`, `liquid`)
    expect(tooltip_text(wrapper)).not.toContain(`Δ vs`)
  })

  // α-Fe and δ-Fe as one bcc phase, and a model flipping bcc ⇄ fcc: each tick is keyed apart
  // and matched to the reference's entry into its phase nearest in temperature (fcc: 1060 is
  // nearer 1185 than 1400; bcc: 1715 nearer 1667 than 1300)
  test(`rows re-entering a phase render with Δ per transition`, async () => {
    const fe = (label: string, temps: number[]): LadderRow => ({
      label,
      transitions: temps.map((temperature, idx) => ({
        from: idx % 2 ? `fcc` : `bcc`,
        to: idx === temps.length - 1 ? `liquid` : idx % 2 ? `bcc` : `fcc`,
        temperature,
      })),
    })
    const rows = [
      fe(`Experiment`, [1185, 1667, 1811]),
      fe(`Model`, [1060, 1300, 1400, 1715, 1765]),
    ]
    const wrapper = await mount_ladder({ rows, phases: undefined })
    expect(wrapper.querySelector(`.status-message`)).toBeNull()
    expect(band_phases(wrapper, `Model`).join(` `)).toBe(`bcc fcc bcc fcc bcc liquid`)
    expect(wrapper.querySelectorAll(`.reference-lines line`)).toHaveLength(3)
    const labels = [...row_el(wrapper, `Model`).querySelectorAll(`.transition`)].map((el) =>
      el.getAttribute(`aria-label`),
    )
    // oxfmt-ignore
    expect(labels).toStrictEqual([`bcc → fcc at 1060 K, Δ vs Experiment −125 K`, `fcc → bcc at 1300 K`, `bcc → fcc at 1400 K`, `fcc → bcc at 1715 K, Δ vs Experiment +48 K`, `bcc → liquid at 1765 K, Δ vs Experiment −46 K`].map((text) => `Model: ${text}`))
  })

  // too-long labels and flags end in an ellipsis within their room, the full text in a <title>
  test.each([640, 360])(`long labels are ellipsized at width %i`, async (width) => {
    const label = `MACE-MP-0-medium-omat-ft-2024-12 seed 0 `.repeat(4)
    const flag = `melts from the wrong solid `.repeat(5)
    const rows = [ti.rows[0], { ...ti.rows[1], label, flag }]
    const wrapper = await mount_ladder({ rows }, width)
    const texts = [...row_el(wrapper, label).querySelectorAll(`text.row-label, text.flag`)]
    const shown = texts.map((text) =>
      [...text.childNodes]
        .map((node) => (node.nodeName.toLowerCase() === `title` ? `` : node.textContent))
        .join(``),
    )
    expect(shown.join(``)).toMatch(/^MACE-MP-0.*….*⚠ melts.*…$/s)
    expect(texts[0].querySelector(`title`)?.textContent).toContain(label)
  })
})
