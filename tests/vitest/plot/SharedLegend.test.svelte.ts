import { type DataSeries, ScatterPlot, SharedLegend } from '#lib/plot/index.ts'
import { flushSync, mount, tick, unmount } from 'svelte'
import { beforeEach, expect, test, vi } from 'vite-plus/test'
import { doc_query } from '../setup.ts'

const line = (label: string, color: string): DataSeries => ({
  x: [0, 1],
  y: [0, 1],
  label,
  markers: `line`,
  line_style: { color },
})
const settle = async () => {
  for (let round = 0; round < 3; round++) await tick()
  flushSync()
}

beforeEach(() => {
  document.body.innerHTML = `<div id="legend"></div><div id="plots"></div>`
})

test(`plots naming a shared legend list, toggle and leave it together`, async () => {
  const hidden: Record<string, readonly (string | number)[]> = {}
  const mount_plot = (name: string, series: DataSeries[], shared = `figure`) =>
    mount(ScatterPlot, {
      target: doc_query(`#plots`),
      props: {
        series,
        legend: { shared },
        on_hidden_series_change: (next) => (hidden[name] = next),
      },
    })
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
    return new DOMRect(
      0,
      plots.findIndex((plot) => plot.contains(this)),
    )
  })
  // entries of each plot's own legend, drawn while no shared one on the page lists them
  const own = () =>
    [...document.querySelectorAll(`#plots .scatter`)].map(
      (plot) => plot.querySelectorAll(`.legend-item`).length,
    )
  await settle()
  expect(own()).toStrictEqual([2, 1, 1, 1])
  const legend = mount(SharedLegend, {
    target: doc_query(`#legend`),
    props: { name: `figure` },
  })
  await settle()
  expect(own()).toStrictEqual([0, 0, 0, 1])

  const items = () => [...document.querySelectorAll<HTMLElement>(`#legend .legend-item`)]
  const listed = () =>
    items().map((item) => [
      item.textContent?.trim(),
      item.querySelector(`line`)?.getAttribute(`stroke`),
      item.getAttribute(`aria-pressed`),
    ])
  const rest = [
    [`B`, `blue`, `true`],
    [`A`, `green`, `true`],
  ]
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
  const hidden: (readonly (string | number)[])[] = [[`unset`], [`unset`]]
  const group = { legend_group: `g` }
  const sets = [
    [{ ...line(`A`, `red`), ...group }, line(`C`, `green`)],
    [
      { ...line(`A`, `red`), ...group },
      { ...line(`B`, `blue`), ...group, visible: false },
    ],
  ]
  for (const [idx, series] of sets.entries()) {
    const on_hidden_series_change = (next: readonly (string | number)[]) => {
      hidden[idx] = next
    }
    const props = { series, legend: { shared: `groups` }, on_hidden_series_change }
    mount(ScatterPlot, { target: doc_query(`#plots`), props })
  }
  mount(SharedLegend, { target: doc_query(`#legend`), props: { name: `groups` } })
  await settle()
  const click = async (selector: string, type = `click`) => {
    doc_query(`#legend ${selector}`).dispatchEvent(new MouseEvent(type, { bubbles: true }))
    await settle()
  }
  const header = `.group-label`
  await click(header) // one is hidden, so all show, which the first plot does already
  expect(hidden).toStrictEqual([[`unset`], []])
  await click(header)
  expect(hidden).toStrictEqual([[0], [0, 1]])
  await click(header)
  expect(hidden).toStrictEqual([[], []])

  const last = [...document.querySelectorAll(`#legend .legend-item`)].findLast((item) =>
    item.textContent?.includes(`C`),
  )
  last?.setAttribute(`id`, `entry-c`)
  await click(`#entry-c`, `dblclick`) // alone in the first plot, the second has none
  expect(hidden).toStrictEqual([[0], [0, 1]])
  await click(`#entry-c`, `dblclick`)
  expect(hidden).toStrictEqual([[], []])
})
