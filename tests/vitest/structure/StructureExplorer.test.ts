import type { DataSeries } from '#lib/plot/index.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import StructureExplorer from '#lib/structure/StructureExplorer.svelte'
import { flushSync } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { mount_in_test, query } from '../setup.ts'
import { make_crystal } from '../test-fixtures.ts'

type PointRef = { series_idx: number; point_idx: number }
type PlotProps = {
  series: DataSeries[]
  title?: string
  highlighted_ids?: number[]
  selected_point: PointRef | null
  on_point_click: (data: { point: PointRef }) => void
}

// What the explorer hands its plot and viewer, whose own behavior their tests cover
const shown = vi.hoisted(() => ({}) as { plot: unknown; viewer: unknown })
vi.mock(`#lib/plot/scatter/ScatterPlot.svelte`, () => ({
  default: (_anchor: Node, props: unknown) => void (shown.plot = props),
}))
vi.mock(`#lib/structure/Structure.svelte`, () => ({
  default: (_anchor: Node, props: unknown) => void (shown.viewer = props),
}))
const plot = () => shown.plot as PlotProps
const viewer = () => shown.viewer as { structure?: AnyStructure; allow_file_drop: boolean }

const structures = [[`Na`, `Cl`], [`Na`], [`Li`, `Cl`], [`Fe`]].map((elements, struct_idx) =>
  make_crystal(
    4 + struct_idx,
    elements.map((element, idx) => [element, [idx / 2, 0, 0]]),
  ),
)
const click = (series_idx: number, point_idx: number): void => {
  plot().on_point_click({ point: { series_idx, point_idx } })
  flushSync()
}
const tile = (target: HTMLElement, symbol: string): HTMLElement => {
  const tiles = [...target.querySelectorAll<HTMLElement>(`.element-tile`)]
  const found = tiles.find((node) => node.querySelector(`.symbol`)?.textContent === symbol)
  if (!found) throw new Error(`no ${symbol} tile`)
  return found
}

describe(`StructureExplorer`, () => {
  test.each<[string, DataSeries[], [number, number, number][]]>([
    [
      `points of all series run through the structures in order`,
      [
        { x: [1, 2], y: [1, 2] },
        { x: [3, 4], y: [3, 4] },
      ],
      [
        [0, 1, 1],
        [1, 0, 2],
        [1, 1, 3],
      ],
    ],
    [
      `point_ids name structures, other ids select nothing`,
      [
        { x: [1, 2], y: [1, 2], point_ids: [3, 1] },
        { x: [0, 9], y: [0, 9], point_ids: [`reference`, 4] },
      ],
      [
        [0, 0, 3],
        [1, 0, 3],
        [1, 1, 3],
        [0, 1, 1],
      ],
    ],
  ])(`%s`, (_desc, series, clicks) => {
    // one per structure: typeset, none, plain, sanitized
    const titles = [`v<sub>Cl</sub> in NaCl`, ``, `LiCl`, `Fe<script>x</script>`]
    const target = mount_in_test(StructureExplorer, { structures, series, titles })
    const title = () => target.querySelector(`.pane h4`)?.innerHTML
    expect(viewer().structure).toBe(structures[0])
    expect(title()).toBe(titles[0])
    expect(viewer().allow_file_drop).toBe(false)
    expect(plot().series.map(({ markers }) => markers)).toStrictEqual([`points`, `points`])
    let marked = plot().selected_point
    for (const [series_idx, point_idx, structure_idx] of clicks) {
      click(series_idx, point_idx)
      expect(viewer().structure).toBe(structures[structure_idx])
      expect(title()).toBe(
        [titles[0], undefined, `LiCl`, `Fe&lt;script&gt;x&lt;/script&gt;`][structure_idx],
      )
      const selects = plot().series[series_idx].point_ids?.[point_idx] === structure_idx
      if (selects) marked = { series_idx, point_idx }
      expect(plot().selected_point).toStrictEqual(marked)
    }
  })

  test(`element tiles count structures and dim the points of those without them`, () => {
    const series = [{ x: [1, 2, 3, 4], y: [1, 2, 3, 4] }]
    const props = { structures, series, show_elements: true, plot_props: { title: `Map` } }
    const target = mount_in_test(StructureExplorer, props)
    const status = () =>
      query(target, `.elements p`).textContent?.replaceAll(/\s+/g, ` `).trim()
    const press = (symbol: string): void => {
      tile(target, symbol).click()
      flushSync()
    }
    const active = () =>
      [...target.querySelectorAll(`.element-tile.active .symbol`)].map(
        (node) => node.textContent,
      )
    expect(plot().title).toBe(`Map`)
    expect(plot().highlighted_ids ?? null).toBeNull()
    expect(active().toSorted()).toStrictEqual([`Cl`, `Na`]) // the shown structure's elements
    expect(tile(target, `Na`).textContent).toContain(`2`)

    press(`Cl`)
    expect(plot().highlighted_ids).toStrictEqual([0, 2])
    expect(status()).toBe(`2 of 4 structures contain Cl Show all`)
    press(`He`) // in no structure: filtering by it would dim every point
    press(`Li`)
    expect(plot().highlighted_ids).toStrictEqual([2])
    expect(status()).toBe(`1 of 4 structures contain Cl + Li Show all`)
    expect(active()).toStrictEqual([`Li`, `Cl`])
    query(target, `.elements button`).click()
    flushSync()
    expect(plot().highlighted_ids ?? null).toBeNull()
  })
})
