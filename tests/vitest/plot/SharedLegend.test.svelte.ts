import { type DataSeries, ScatterPlot, SharedLegend } from '#lib/plot/index.ts'
import { mount, unmount } from 'svelte'
import { beforeEach, expect, test, vi } from 'vite-plus/test'
import { doc_query, settle, shown_text } from '../setup.ts'

const line = (label: string, color: string): DataSeries => ({
  x: [0, 1],
  y: [0, 1],
  label,
  markers: `line`,
  line_style: { color },
})
type Hidden = readonly (string | number)[]

beforeEach(() => {
  document.body.innerHTML = `<div id="legend"></div><div id="plots"></div>`
})

test(`plots naming a shared legend list, toggle and leave it together`, async () => {
  const hidden: Record<string, Hidden> = {}
  const mount_plot = (name: string, series: DataSeries[], shared = `figure`) => {
    const on_hidden_series_change = (next: Hidden) => (hidden[name] = next)
    const props = { series, legend: { shared }, on_hidden_series_change }
    return mount(ScatterPlot, { target: doc_query(`#plots`), props })
  }
  mount_plot(`first`, [line(`A`, `red`), line(`B`, `blue`)])
  // one entry would get no legend of its own, but joins the shared one
  const second = mount_plot(`second`, [line(`A`, `red`)])
  mount_plot(`third`, [line(`A`, `green`)]) // alike in label, not in look
  mount_plot(`other`, [line(`A`, `red`)], `elsewhere`)
  // one plot above the other, as entries list by position
  const plots = [...document.querySelectorAll(`#plots .scatter`)]
  vi.spyOn(Element.prototype, `getBoundingClientRect`).mockImplementation(function (
    this: Element,
  ) {
    return DOMRect.fromRect({ y: plots.findIndex((plot) => plot.contains(this)) })
  })
  // entries of each plot's own legend, drawn while no shared one on the page lists them
  const own = () =>
    [...document.querySelectorAll(`#plots .scatter`)].map(
      (plot) => plot.querySelectorAll(`.legend-item`).length,
    )
  await settle()
  expect(own()).toStrictEqual([2, 1, 1, 1])
  const target = doc_query(`#legend`)
  const legend = mount(SharedLegend, { target, props: { name: `figure` } })
  await settle()
  expect(own()).toStrictEqual([0, 0, 0, 1])

  const items = () => [...document.querySelectorAll<HTMLElement>(`#legend .legend-item`)]
  const listed = () =>
    items().map((item) => [
      shown_text(item),
      item.querySelector(`line`)?.getAttribute(`stroke`),
      item.getAttribute(`aria-pressed`),
    ])
  const rest = [[`B`, `blue`, `true`], [`A`, `green`, `true`]] // oxfmt-ignore
  expect(listed()).toStrictEqual([[`A`, `red`, `true`], ...rest])

  items()[0].click()
  await settle()
  expect(listed()).toStrictEqual([[`A`, `red`, `false`], ...rest])
  expect(Object.keys(hidden)).toStrictEqual([`first`, `second`])
  expect([hidden.first.length, hidden.second.length]).toStrictEqual([1, 1])
  items()[0].click()
  await settle()
  expect(hidden).toStrictEqual({ first: [], second: [] })

  await unmount(second)
  await settle()
  expect(listed()).toStrictEqual([[`A`, `red`, `true`], ...rest]) // the first plot's remains
  await unmount(legend)
  await settle()
  expect(own()).toStrictEqual([2, 1, 1])
})

test(`groups and double clicks act on all plots alike, whatever each shows`, async () => {
  const hidden: Hidden[] = [[`unset`], [`unset`]]
  const in_group = { ...line(`A`, `red`), legend_group: `g` }
  const sets = [
    [in_group, line(`C`, `green`)],
    [in_group, { ...line(`B`, `blue`), legend_group: `g`, visible: false }],
  ]
  for (const [idx, series] of sets.entries()) {
    const on_hidden_series_change = (next: Hidden) => (hidden[idx] = next)
    const props = { series, legend: { shared: `groups` }, on_hidden_series_change }
    mount(ScatterPlot, { target: doc_query(`#plots`), props })
  }
  mount(SharedLegend, { target: doc_query(`#legend`), props: { name: `groups` } })
  await settle()
  const entry = (label: string) =>
    [...document.querySelectorAll(`#legend .legend-item`)].find(
      (item) => shown_text(item) === label,
    )
  for (const [label, expected] of [
    [`g`, [[`unset`], []]], // one is hidden, so all show, which the first plot does already
    [`g`, [[0], [0, 1]]],
    [`g`, [[], []]],
    [`C`, [[0], [0, 1]]], // alone in the first plot, the second has none
    [`A`, [[1], [1]]], // hidden until now
    [`A`, [[], []]],
  ] as const) {
    const target = label === `g` ? doc_query(`#legend .group-label`) : entry(label)
    const type = label === `g` ? `click` : `dblclick`
    target?.dispatchEvent(new MouseEvent(type, { bubbles: true }))
    await settle()
    expect(hidden).toStrictEqual(expected)
  }
})
