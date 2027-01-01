import EosPlot from '#lib/eos/EosPlot.svelte'
import type { EosFit } from '#lib/eos/index.ts'
import { createRawSnippet, flushSync, tick } from 'svelte'
import { describe, expect, test } from 'vite-plus/test'
import { bind_props, fire, mount_in_test, mount_sized, query } from '../setup.ts'

// Cu-like 9-point scan, see fit.test.ts
const volumes = [10.384, 10.738, 11.092, 11.446, 11.8, 12.154, 12.508, 12.862, 13.216]
const energies = [
  -3.60480992, -3.65001692, -3.67844077, -3.69497369, -3.70053567, -3.69525616, -3.68211321,
  -3.66370053, -3.64106684,
]

describe(`EosPlot`, () => {
  const render = async (props: Record<string, unknown>) => {
    const bound: { fits: EosFit[] } = { fits: [] }
    const target = mount_in_test(EosPlot, bind_props({ volumes, energies, ...props }, bound))
    flushSync()
    await tick()
    const text = (selector: string) =>
      target.querySelector(selector)?.textContent?.replaceAll(/\s+/g, ` `).trim()
    return {
      target,
      fits: bound.fits,
      legend: text(`.legend`),
      error: text(`.status-message`),
      n_markers: target.querySelectorAll(`path.marker`).length,
    }
  }

  test(`reports controls opened in the nested plot`, async () => {
    const state = { controls_open: false }
    const plot = await mount_sized(EosPlot, bind_props({ volumes, energies }, state), {
      selector: `.scatter`,
    })
    await fire(query(plot, `.control-pane-toggle`))
    expect(state.controls_open).toBe(true)
  })

  // kinds is deduped and fitted in order; a lone data series needs no legend
  test.each([
    [
      `deduped kinds in order`,
      { kinds: [`vinet`, `birch_murnaghan`, `vinet`] },
      [`vinet`, `birch_murnaghan`],
      `E(V) data Vinet fit Birch–Murnaghan fit`,
    ],
    [`legend={null}`, { legend: null }, [`birch_murnaghan`], undefined],
    [`kinds=[]`, { kinds: [] }, [], undefined],
  ])(`%s: fits and legend`, async (_desc, props, fit_kinds, expected_legend) => {
    const { fits, legend, error, n_markers } = await render(props)
    expect(fits.map((fit) => fit.kind)).toStrictEqual(fit_kinds)
    expect(legend).toBe(expected_legend)
    expect(error).toBeUndefined()
    expect(n_markers).toBe(volumes.length)
  })

  // series 0 is the data, 1 the (only) Birch–Murnaghan fit; the tooltip shows point_idx 0 of
  // the hovered series (V = 10.384 for the data, the curve's 10.2 start for the fit)
  test.each([
    [
      `fit with params`,
      1,
      {},
      // ± the one-sigma errors fit_eos reports (B0's 0.00814 eV/Å³ is 1.3 GPa)
      [
        `Birch–Murnaghan fit`,
        `V: 10.2 Å³`,
        `B0: 139.1 ± 1.3 GPa`,
        `B0': 5.26 ± 0.41`,
        `RMSE: 0.54 meV`,
      ],
      [],
    ],
    [`fit without params`, 1, { show_fit_params: false }, [`Birch–Murnaghan fit`], [`B0`]],
    [`data point`, 0, {}, [`E(V) data`, `V: 10.4 Å³`], [`B0`, `RMSE`]],
  ])(`tooltip on %s`, async (_desc, series_idx, props, includes, excludes) => {
    const tooltip_point = { x: 0, y: 0, series_idx, point_idx: 0 }
    const inputs = { volumes, energies, hovered: true, tooltip_point, ...props }
    const root = await mount_sized(EosPlot, inputs, { selector: `.scatter` })
    const text = root.querySelector(`.plot-tooltip`)?.textContent?.replaceAll(/\s+/g, ` `)
    for (const expected of includes) expect(text).toContain(expected)
    for (const unexpected of excludes) expect(text).not.toContain(unexpected)
  })

  // ScatterPlot throws on x/y length mismatch, which used to take down the whole component
  // before the fit error could be shown
  test.each([
    [{ energies: energies.slice(0, 5) }, /9 volumes but 5 energies/, 0],
    [{ volumes: [1, 2, 3, 4], energies: [1, 2, 3, 4] }, /must bracket/, 4],
  ])(`shows fit errors for %j and keeps rendering`, async (props, message, n_markers) => {
    const children = createRawSnippet(() => ({ render: () => `<b class="overlay">mine</b>` }))
    const result = await render({ ...props, children })
    expect(result.fits).toStrictEqual([])
    expect(result.error).toMatch(message)
    expect(result.n_markers).toBe(n_markers)
    // one root, the plot (a sibling error took its own cell in grid parents) with the error floating on top
    expect(result.target.childElementCount).toBe(1)
    expect(result.target.firstElementChild?.classList).toContain(`scatter`)
    expect(result.target.querySelector(`.overlay`)?.textContent).toBe(`mine`)
    expect(result.target.querySelector(`.viewer-notices .status-message`)).not.toBeNull()
    // error_msg is a writable $derived: dismissing overrides it until the inputs change
    await fire(query(result.target, `.status-message button`))
    expect(result.target.querySelector(`.status-message`)).toBeNull()
  })

  test(`says so when there is no data, once the fit error is dismissed`, async () => {
    const { target, error } = await render({ volumes: [], energies: [] })
    expect(error).toMatch(/at least 4 volumes, got 0/)
    await fire(query(target, `.status-message button`))
    expect(target.querySelector(`.empty-state`)).not.toBeNull()
  })
})
