import { type DataSeries, ScatterPlot, SharedLegend } from '#lib/plot/index.ts'
import type { ComponentProps } from 'svelte'
import { flushSync, mount, tick, unmount } from 'svelte'
import { beforeEach, expect, test } from 'vite-plus/test'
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
  const mount_plot = (name: string, props: Partial<ComponentProps<typeof ScatterPlot>>) =>
    mount(ScatterPlot, {
      target: doc_query(`#plots`),
      props: {
        legend: { shared: `figure` },
        on_hidden_series_change: (next) => (hidden[name] = next),
        ...props,
      },
    })
  mount_plot(`first`, { series: [line(`A`, `red`), line(`B`, `blue`)] })
  // one entry would get no legend of its own, but joins the shared one
  const second = mount_plot(`second`, { series: [line(`A`, `red`)] })
  mount_plot(`other`, { series: [line(`A`, `red`)], legend: { shared: `elsewhere` } })
  mount(SharedLegend, { target: doc_query(`#legend`), props: { name: `figure` } })
  await settle()

  // only the plot whose shared legend is not on the page draws its own
  const own = [...document.querySelectorAll(`#plots .scatter`)].map(
    (plot) => plot.querySelectorAll(`.legend`).length,
  )
  expect(own).toStrictEqual([0, 0, 1])
  const items = () => [...document.querySelectorAll<HTMLElement>(`#legend .legend-item`)]
  const labels = () => items().map((item) => item.textContent?.trim())
  const pressed = () => items().map((item) => item.getAttribute(`aria-pressed`))
  expect(labels()).toStrictEqual([`A`, `B`])

  items()[0].click()
  await settle()
  expect(pressed()).toStrictEqual([`false`, `true`])
  expect(Object.keys(hidden)).toStrictEqual([`first`, `second`])
  expect([hidden.first.length, hidden.second.length]).toStrictEqual([1, 1])
  items()[0].click()
  await settle()
  expect(pressed()).toStrictEqual([`true`, `true`])
  expect(hidden).toStrictEqual({ first: [], second: [] })

  await unmount(second)
  await settle()
  expect(labels()).toStrictEqual([`A`, `B`]) // the first plot's remain
})

test(`entries alike in label but not in look stay apart`, async () => {
  const props = { legend: { shared: `mixed` } }
  for (const color of [`red`, `blue`]) {
    const series = [line(`A`, color)]
    mount(ScatterPlot, { target: doc_query(`#plots`), props: { ...props, series } })
  }
  const legend = mount(SharedLegend, {
    target: doc_query(`#legend`),
    props: { name: `mixed` },
  })
  await settle()
  const strokes = [...document.querySelectorAll(`#legend .legend-item line`)].map((node) =>
    node.getAttribute(`stroke`),
  )
  expect(strokes).toStrictEqual([`red`, `blue`])
  await unmount(legend)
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

test(`plots draw their own legends while no shared one lists them`, async () => {
  for (const series of [[line(`A`, `red`), line(`B`, `blue`)], [line(`A`, `red`)]]) {
    const props = { series, legend: { shared: `late` } }
    mount(ScatterPlot, { target: doc_query(`#plots`), props })
  }
  const own_entries = () => document.querySelectorAll(`#plots .legend-item`).length
  await settle()
  expect(own_entries()).toBe(3)
  const legend = mount(SharedLegend, { target: doc_query(`#legend`), props: { name: `late` } })
  await settle()
  expect(own_entries()).toBe(0)
  expect(document.querySelectorAll(`#legend .legend-item`)).toHaveLength(2)
  await unmount(legend)
  await settle()
  expect(own_entries()).toBe(3)
})
