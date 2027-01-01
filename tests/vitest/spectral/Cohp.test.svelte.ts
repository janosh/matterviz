import Cohp from '#lib/spectral/Cohp.svelte'
import { add_alpha, plot_color } from '#lib/colors/index.ts'
import { type CohpData, parse_cohpcar, parse_doscar } from '#lib/spectral/lobster.ts'
import type { ElectronicDos } from '#lib/spectral/types.ts'
import { lobster_samples } from '#site/electronic/lobster/index.ts'
import type { ComponentProps } from 'svelte'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vite-plus/test'
import {
  bind_props,
  fire,
  flush_layout,
  mock_legend_box,
  mount_sized,
  mouse,
  plot_svg,
  shown_text,
  translate_of,
} from '../setup.ts'

// A COHPCAR with 3 Fe pairs over 5 energies from -2 to 2 eV, values cycling so curves differ
const cohpcar = (n_spins: 1 | 2, efermi = 6.5): string => {
  const n_columns = 4
  const rows = [-2, -1, 0, 1, 2].map((energy) =>
    [
      energy,
      ...Array.from(
        { length: 2 * n_columns * n_spins },
        (_, idx) => ((idx * 7 + energy * 3) % 5) / 10 - 0.2,
      ),
    ].join(` `),
  )
  return [
    `COHPCAR.lobster`,
    `${n_columns} ${n_spins} 5 -2 2 ${efermi}`,
    `Average`,
    `No.1:Fe1->Fe2(2.45085)`,
    `No.2:Fe1->Fe1(2.83000)`,
    `No.3:Fe2->Fe2(2.83000)`,
    ...rows,
  ].join(`\n`)
}
const restricted = parse_cohpcar(cohpcar(1), `COHP`)
const spin = parse_cohpcar(cohpcar(2), `COHP`)
// real orbital-resolved COBI (LaTaN2O demo sample)
const cobi_files = lobster_samples[`LaTaN2O-COBI`].by_kind.get(`COBI`)
if (!cobi_files) throw new Error(`LaTaN2O-COBI sample has no COBICAR`)
const cobi = cobi_files.cohp
// real KF DOSCAR.lobster (pymatgen test file), energies relative to E_F
const kf_dos = parse_doscar(
  readFileSync(`${import.meta.dirname}/../fixtures/lobster/DOSCAR.lobster.spin`, `utf8`),
).total

const mount_plot = (props: Partial<ComponentProps<typeof Cohp>>) =>
  mount_sized(Cohp, props, { selector: `.scatter`, width: 500, height: 400 })
// drawn curves by stroke color, dash and width
const curves = () =>
  [...document.querySelectorAll(`path[fill="none"][stroke-width]`)]
    .filter((path) => path.closest(`.scatter`) && !path.closest(`.legend, .plot-legend`))
    .map((path) => ({
      stroke: path.getAttribute(`stroke`),
      dash: path.getAttribute(`stroke-dasharray`),
      width: Number(path.getAttribute(`stroke-width`)),
    }))
    .filter(({ stroke }) => /^(?:#|rgb)/.test(stroke ?? ``))
const texts = () =>
  [...document.querySelectorAll(`.scatter text`)].map((node) => node.textContent ?? ``)

describe(`Cohp`, () => {
  // spin-restricted: one curve per pair (+ integrated, + average); overlay doubles spin-polarized
  // oxfmt-ignore
  it.each([
    [`restricted`, restricted, {}, 3, 0, 0],
    [`average + integrated`, restricted, { show_average: true, show_integrated: true }, 8, 0, 4],
    [`spin overlay`, spin, {}, 6, 3, 0],
    [`spin overlay + integrated`, spin, { show_integrated: true }, 12, 3, 3],
    [`spin sum`, spin, { spin_mode: `sum` }, 3, 0, 0],
    [`spin down only`, spin, { spin_mode: `down_only` }, 3, 3, 0],
    [`spin up only, two pairs`, spin, { spin_mode: `up_only`, bonds: [`1`, `3`] }, 2, 0, 0],
    [`COBI pair + orbital pairs`, cobi, { bonds: [`1`, `1:2p_y-6s`, `2:2s-6s`] }, 3, 0, 0],
  ] as const)(`%s draws the expected curves`, async (_name, cohp, props, n_curves, n_dashed, n_dotted) => {
    await mount_plot({ cohp, ...props })
    const drawn = curves()
    expect(drawn).toHaveLength(n_curves)
    expect(drawn.filter(({ dash }) => dash === `5,3`)).toHaveLength(n_dashed)
    expect(drawn.filter(({ dash }) => dash === `1,3`)).toHaveLength(n_dotted)
  })

  it(`colors pairs in drawn order and fades non-highlighted ones`, async () => {
    await mount_plot({ cohp: restricted, bonds: [`3`, `2`], highlighted_bonds: [`2`] })
    expect(curves()).toStrictEqual([
      { stroke: add_alpha(plot_color(0), 0.25), dash: null, width: 1.5 },
      { stroke: plot_color(1), dash: null, width: 2.75 },
    ])
  })

  it.each([
    [true, [`−COHP (eV)`, `E − EF (eV)`, `bonding →`, `← antibonding`]],
    [false, [`E (eV)`]],
  ] as const)(`shift_to_fermi=%s labels axes and sides`, async (shift_to_fermi, labels) => {
    await mount_plot({
      cohp: restricted,
      shift_to_fermi,
      show_integrated: true,
      controls_open: true,
    })
    // one flex item for the checkbox label text, else the label's gap splits off the subscript
    const fermi_toggle = [
      ...document.querySelectorAll(`label:has(> input[type=checkbox])`),
    ].find((label) => label.textContent?.includes(`E − EF`))
    expect(fermi_toggle?.querySelector(`:scope > span > sub`)?.textContent).toBe(`F`)
    const all_text = texts().join(`|`)
    for (const label of [...labels, `−ICOHP (eV)`]) expect(all_text).toContain(label)
    expect(document.querySelector(`.fermi-level-line`)).toBeInstanceOf(SVGLineElement)
    // legend rows name each pair by atoms, label and length
    expect(document.body.textContent).toContain(`Fe1–Fe2 #1 (2.451 Å)`)
  })

  // E_F sits where it is in the data, relative or absolute; a DOS beside the curves (real KF
  // DOSCAR.lobster, energies relative to its E_F like the COHPCAR's) shares their energy axis:
  // same ticks at the same heights, E_F on one line
  // A title sits over the COHP pane alone, whose top padding the DOS beside it shares: its room
  // counts once (added per round of that sharing, it grew until Svelte stopped the effects)
  it.each([
    [true, 800, true, undefined],
    [false, 800, true, undefined],
    [true, 400, true, undefined],
    [true, 800, false, undefined],
    [false, 800, false, undefined],
    [true, 800, true, `Fe-Fe bonding`],
    [true, 400, true, `Fe-Fe bonding`],
  ])(
    `shift_to_fermi=%s, %ipx, DOS %s, title %s: E_F on the energy axis, panes aligned`,
    async (shift_to_fermi, width, with_dos, title) => {
      mock_legend_box({ width: 60, height: 40 }) // laid out: the panes report their padding
      const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
      // energies -2..2 relative to E_F = -1.5 eV, -3.5..0.5 absolute
      const cohp = parse_cohpcar(cohpcar(1, -1.5), `COHP`)
      const root = await mount_sized(
        Cohp,
        { cohp, shift_to_fermi, title, ...(with_dos && { doses: { Total: kf_dos } }) },
        { selector: `.cohp-and-dos`, width, height: 400 },
      )
      expect(error_spy.mock.calls.flat().join(` `)).not.toContain(`effect_update_depth`)
      const [cohp_plot, dos_plot] = root.querySelectorAll(`.scatter`)
      expect(cohp_plot.querySelector(`.plot-title`)?.textContent.trim()).toBe(title)
      const fermi_y = (plot: Element) =>
        Number(plot.querySelector(`.fermi-level-line`)?.getAttribute(`y1`))
      const y_ticks = (plot: Element) =>
        [...plot.querySelectorAll(`.y-axis .tick`)].map((tick) => [
          tick.querySelector(`text`)?.textContent,
          translate_of(tick).y,
        ])
      const tick_y = Object.fromEntries(y_ticks(cohp_plot))
      expect(y_ticks(cohp_plot).map(([text]) => text)).toStrictEqual(
        shift_to_fermi ? [`-2`, `-1`, `0`, `1`, `2`] : [`-3`, `-2`, `-1`, `0`],
      )
      if (shift_to_fermi) expect(fermi_y(cohp_plot)).toBeCloseTo(tick_y[`0`], 6)
      else expect(fermi_y(cohp_plot)).toBeCloseTo((tick_y[`-1`] + tick_y[`-2`]) / 2, 6)
      expect(root.classList.contains(`side`)).toBe(with_dos && width >= 520)
      expect(Boolean(dos_plot)).toBe(with_dos)
      if (!dos_plot || width < 520) return // stacked: the DOS plots energy along x
      // the DOS takes the titled pane's top padding once that pane has reported it
      await vi.waitFor(() => expect(y_ticks(dos_plot)).toStrictEqual(y_ticks(cohp_plot)))
      expect(fermi_y(dos_plot)).toBeCloseTo(fermi_y(cohp_plot), 6)
      expect(error_spy.mock.calls.flat().join(` `)).not.toContain(`effect_update_depth`)
    },
  )

  // the plot binds its view for the DOS link: new data must not keep the last data's view
  it(`new data with a DOS spans its own energies in both panes`, async () => {
    const props = $state<{ cohp: CohpData; doses?: { Total: ElectronicDos } }>({ cohp: cobi })
    await mount_sized(Cohp, props, { selector: `.scatter`, width: 800, height: 400 })
    const y_ticks = () =>
      [...document.querySelectorAll(`.scatter`)].map((plot) =>
        [...plot.querySelectorAll(`.y-axis .tick text`)].map((text) => text.textContent),
      )
    expect(y_ticks()).toStrictEqual([[`-8`, `-6`, `-4`, `-2`, `0`, `2`, `4`, `6`]]) // COBI: -7.9..5 eV
    props.cohp = parse_cohpcar(cohpcar(1), `COHP`)
    props.doses = { Total: kf_dos }
    flush_layout() // the DOS pane is measured once mounted
    const ticks = y_ticks()
    expect(ticks).toHaveLength(2)
    expect(ticks[0]).toStrictEqual(ticks[1])
    expect(ticks[0]).not.toContain(`-8`) // energies -2..2
    expect(ticks[0]).toContain(`2`)
  })

  // the tooltip of series 0's third energy, named through ScatterPlot's own props. A pair's
  // curves share its label, so a shared row says which integral and (in overlay mode, where the
  // label has no arrow) which spin it reads
  it.each<[string, Partial<ComponentProps<typeof Cohp>>, string]>([
    [
      `a lone curve`,
      { cohp: spin, bonds: [`1`] },
      `Fe1–Fe2 #1 (2.451 Å) E − EF: 0 eV −COHP: −0.2 eV Spin: up`,
    ],
    [
      `every curve of a pair`,
      { cohp: spin, bonds: [`1`], show_integrated: true, hover_config: { shared: true } },
      `E − EF: 0 eV Fe1–Fe2 #1 (2.451 Å): −0.2 eV up Fe1–Fe2 #1 (2.451 Å): 0.2 eV down Fe1–Fe2 #1 (2.451 Å): 0.1 eV integrated, up Fe1–Fe2 #1 (2.451 Å): 0 eV integrated, down`,
    ],
    [
      `one spin without repeating it`,
      { cohp: spin, bonds: [`1`, `2`], spin_mode: `up_only`, hover_config: { shared: true } },
      `E − EF: 0 eV Fe1–Fe2 #1 (2.451 Å) ↑: −0.2 eV Fe1–Fe1 #2 (2.83 Å) ↑: −0.1 eV`,
    ],
    [
      `unit-less COBI at four decimals`,
      {
        cohp: cobi,
        bonds: [`1`, `1:2p_y-6s`],
        show_integrated: true,
        hover_config: { shared: true },
      },
      `E − EF: −7.704 eV O5–Ta2 #1 (1.995 Å): 0.1049 O5–Ta2 #1 (1.995 Å): 0.1674 integrated O5[2p_y]–Ta2[6s] #1: 0.0131 O5[2p_y]–Ta2[6s] #1: 0.0042 integrated`,
    ],
  ])(`tooltip reads %s`, async (_name, props, text) => {
    const tooltip_point = { x: 0, y: 0, series_idx: 0, point_idx: 2 }
    // `hovered` and `tooltip_point` reach the plot through Cohp's rest props
    const plot = await mount_plot({ ...props, tooltip_point, hovered: true } as ComponentProps<
      typeof Cohp
    >)
    expect(shown_text(plot.querySelector(`.plot-tooltip`))).toBe(text)
    // the energy is on y, so a shared hover's guide runs across the plot
    const guide = plot.querySelector(`.shared-hover line`)
    expect(guide === null).toBe(!props.hover_config?.shared)
    expect(guide?.getAttribute(`y1`)).toBe(guide?.getAttribute(`y2`))
  })

  // the Average curve reports its hover but belongs to no pair, so clicks on it pass nothing
  // oxfmt-ignore
  it.each([
    [`a pair`, { bonds: [`2`] }, plot_color(0), `2`, [`2`]],
    [`the average`, { bonds: [], show_average: true }, `#8c8c8c`, `average`, []],
    // series_idx 1: hover and clicks resolve by the curve's own index
    [`a pair after the average`, { bonds: [`2`], show_average: true }, plot_color(0), `2`, [`2`]],
  ] as const)(
    `reports hovering %s and passes its clicks on`,
    async (_name, props, stroke, hovered, clicks) => {
      const on_bond_click = vi.fn()
      const state = { hovered_bond: null as string | null }
      const plot = await mount_plot(
        bind_props(
          { cohp: restricted, ...props, on_bond_click, line_tween: { duration: 0 } },
          state,
        ),
      )
      const svg = plot_svg(plot)
      svg.getBoundingClientRect = () => DOMRect.fromRect({ width: 500, height: 400 })
      const path = plot.querySelector(`path[fill="none"][stroke="${stroke}"]`)
      const [clientX, clientY] = (path?.getAttribute(`d`)?.match(/-?[\d.]+/g) ?? []).map(
        Number,
      )
      svg.dispatchEvent(mouse(`mousemove`, { clientX, clientY }))
      await new Promise((resolve) => requestAnimationFrame(resolve))
      expect(state.hovered_bond).toBe(hovered)
      await fire(svg, mouse(`click`, { clientX, clientY, detail: 1 }))
      expect(on_bond_click.mock.calls).toStrictEqual(clicks.map((label) => [label]))
      await fire(svg, mouse(`mouseleave`))
      expect(state.hovered_bond).toBeNull()
    },
  )

  it(`throws on unknown pair labels`, async () => {
    await expect(mount_plot({ cohp: restricted, bonds: [`99`] })).rejects.toThrow(
      /no pair or orbital pair "99"/,
    )
  })
})
