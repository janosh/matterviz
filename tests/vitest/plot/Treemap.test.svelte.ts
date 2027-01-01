import Treemap from '#lib/plot/treemap/Treemap.svelte'
import { clear_text_metrics_cache } from '#lib/plot/core/text-metrics.ts'
import type { TreemapArc, TreemapNode } from '#lib/plot/index.ts'
import { PLOT_COLORS } from '#lib/colors/index.ts'
import { type ComponentProps, flushSync, tick } from 'svelte'
import { export_figure } from 'svelte-widgets/figure-export'
import { describe, expect, test, vi } from 'vite-plus/test'
import { expect_a1_hover, tree } from './hierarchy-fixtures.ts'
import {
  count_attribute_updates,
  export_via_pane,
  fire,
  keydown,
  mock_canvas_context,
  mount_sized,
  mouse,
  pattern_id_of,
  query,
  resize_element,
  translate_of,
  trigger_resize_observer,
} from '../setup.ts'

// duration 0 makes zoom transitions synchronous for assertions
const size = { selector: `.treemap`, width: 500, height: 360 }
const mount_sized_treemap = (
  props: Partial<ComponentProps<typeof Treemap>> = {},
): Promise<HTMLElement> =>
  mount_sized(Treemap, { data: tree, tween: { duration: 0 }, ...props }, size)

// Pre-order node indices for the `tree` fixture (root=0). The default
// descending sort places A2 (6) before its smaller sibling A1 (4); the equal-
// value A/B pair keeps input order (stable sort).
const IDX = { A: 1, A2: 2, A1: 3, B: 4 } as const

const cell_rect = (plot: HTMLElement, label: keyof typeof IDX): SVGRectElement =>
  query<SVGRectElement>(plot, `.cells [data-treemap-node-idx="${IDX[label]}"]`)

const n_cells = (plot: HTMLElement) => plot.querySelectorAll(`.cells rect`).length
// Sorted node indices of all rendered cells (which cells survive zoom/max_depth)
const shown_idxs = (plot: HTMLElement) =>
  [...plot.querySelectorAll(`.cells rect[data-treemap-node-idx]`)]
    .map((rect) => Number(rect.getAttribute(`data-treemap-node-idx`)))
    .toSorted((idx_a, idx_b) => idx_a - idx_b)

describe(`Treemap`, () => {
  // explicit/inherited/palette colors come from the shared HierarchyChartState, asserted in
  // Sunburst.test.svelte.ts › renders arcs, center total and resolved colors
  test(`renders cells with value-proportional areas`, async () => {
    const plot = await mount_sized_treemap()
    expect(n_cells(plot)).toBe(4) // A, A1, A2, B (hidden root not rendered)
    // A and B have equal value -> equal area
    const size_of = (label: keyof typeof IDX) => {
      const rect = cell_rect(plot, label)
      return Number(rect.getAttribute(`width`)) * Number(rect.getAttribute(`height`))
    }
    expect(size_of(`A`)).toBeCloseTo(size_of(`B`), 4)
    expect(size_of(`A2`)).toBeGreaterThan(size_of(`A1`)) // 6 > 4
    // cells expose button semantics with a roving tabindex
    expect(cell_rect(plot, `A`).getAttribute(`role`)).toBe(`button`)
    expect(cell_rect(plot, `A`).getAttribute(`aria-label`)).toBe(`A: 10`)
    expect(plot.querySelectorAll(`.cells rect[tabindex="0"]`)).toHaveLength(1)
    // focus moves the tab stop A -> B: only those two cells re-apply their attributes
    const cells = [...plot.querySelectorAll(`.cells rect`)]
    const updates = count_attribute_updates(cells)
    await fire(cell_rect(plot, `B`), new FocusEvent(`focusin`, { bubbles: true }))
    expect(cell_rect(plot, `B`).getAttribute(`tabindex`)).toBe(`0`)
    const moved = new Set<Element>([cell_rect(plot, `A`), cell_rect(plot, `B`)])
    expect(updates.map(Boolean)).toStrictEqual(cells.map((cell) => moved.has(cell)))
  })

  test.each([
    [{ data: [] as TreemapNode[] }, 0],
    [{ data: [{ label: `solo`, value: 1 }] }, 1],
  ])(`renders without error for empty/degenerate data %#`, async (props, expected) => {
    const plot = await mount_sized_treemap(props)
    expect(n_cells(plot)).toBe(expected)
  })

  test(`shows a tooltip and fires hover callback with breadcrumb payload`, async () => {
    const on_node_hover = vi.fn()
    const plot = await mount_sized_treemap({ on_node_hover })
    await fire(cell_rect(plot, `A1`), mouse(`mousemove`))
    expect(plot.querySelector(`.plot-tooltip`)).not.toBeNull()
    expect(Boolean(plot.querySelector(`.hover-veil`)?.getAttribute(`d`))).toBe(true)
    expect(
      [...plot.querySelectorAll(`.cells rect`)].every(
        (cell) => cell.getAttribute(`fill-opacity`) === `1`,
      ),
    ).toBe(true)
    expect_a1_hover(on_node_hover)
  })

  test(`clicking a branch cell zooms in (fires on_zoom + on_node_click, hides siblings)`, async () => {
    const on_node_click = vi.fn()
    const on_zoom = vi.fn()
    const plot = await mount_sized_treemap({ on_node_click, on_zoom })
    await fire(cell_rect(plot, `A`))
    expect(on_node_click).toHaveBeenCalledOnce()
    expect(on_zoom).toHaveBeenCalledOnce()
    expect(on_zoom.mock.calls[0][0].root.id).toBe(`A`)
    await tick()
    // zoomed into A: A itself and sibling B are hidden, A1/A2 fill the viewport
    expect(shown_idxs(plot)).toStrictEqual([IDX.A2, IDX.A1]) // ascending node_idx order
    // breadcrumbs show the zoom path
    const crumbs = [...plot.querySelectorAll(`.breadcrumb`)].map((btn) =>
      btn.textContent?.trim(),
    )
    expect(crumbs).toStrictEqual([`all`, `A`])
  })

  test.each([`A`, `B`] as const)(
    `zoom_on_click=false: clicking %s does not zoom`,
    async (label) => {
      const [on_zoom, on_node_click] = [vi.fn(), vi.fn()]
      const plot = await mount_sized_treemap({ on_node_click, on_zoom, zoom_on_click: false })
      await fire(cell_rect(plot, label))
      expect(on_node_click).toHaveBeenCalledOnce()
      expect(on_zoom).not.toHaveBeenCalled()
      expect(n_cells(plot)).toBe(4)
    },
  )

  test(`clicking a leaf zooms into it (plotly semantics); clicking the zoomed leaf zooms back out`, async () => {
    const [on_zoom, on_node_click] = [vi.fn(), vi.fn()]
    const plot = await mount_sized_treemap({ on_zoom, on_node_click })
    await fire(cell_rect(plot, `B`))
    expect(on_node_click).toHaveBeenCalledOnce()
    expect(on_zoom).toHaveBeenLastCalledWith({ root: expect.objectContaining({ id: `B` }) })
    await tick()
    expect(n_cells(plot)).toBe(1) // leaf zoom root renders full-viewport
    // B's parent is the hidden root, so clicking the zoomed leaf returns to `all`
    await fire(cell_rect(plot, `B`))
    expect(on_zoom).toHaveBeenLastCalledWith({ root: null })
    await tick()
    expect(n_cells(plot)).toBe(4)
  })

  // keyboard zoom must keep focus inside the chart: branch zoom focuses the new
  // root's first child in pre-order (A2, the larger sibling under descending
  // sort), leaf zoom focuses the full-viewport leaf cell itself
  test.each([
    [`branch`, `A`, IDX.A2, 2],
    [`leaf`, `B`, IDX.B, 1],
  ] as const)(
    `keyboard Enter on a %s zooms and moves focus to cell %i`,
    async (_kind, label, focus_idx, cells_after) => {
      const plot = await mount_sized_treemap()
      const cell = cell_rect(plot, label)
      cell.focus()
      await fire(cell, keydown(`Enter`))
      expect(n_cells(plot)).toBe(cells_after)
      const active_idx = document.activeElement?.getAttribute?.(`data-treemap-node-idx`)
      expect(active_idx).toBe(`${focus_idx}`)
    },
  )

  // The chrome floats over the cells, so its icons take their color from whatever is
  // painted beneath. Asserted on the buttons, not the row: a <button> does not inherit
  // `color`, so setting it on the row left the gear at its UA default while the
  // fullscreen button (which declares `color: inherit`) followed along.
  test.each([
    [`dark`, `#20306e`, `white`],
    [`light`, `#f2e6b0`, `black`],
  ])(`chrome buttons contrast a %s cell under the corner`, async (_name, color, expected) => {
    const plot = await mount_sized_treemap({
      data: [
        { label: `left`, color: `#888888`, children: [{ label: `l1`, value: 10 }] },
        { label: `corner`, color, children: [{ label: `c1`, value: 6 }] },
      ],
    })
    const row = query(plot, `.header-controls`)
    const buttons = [...row.children].filter((element) => element.tagName === `BUTTON`)
    expect(buttons.length).toBeGreaterThan(1) // gear + fullscreen
    for (const btn of buttons) expect(getComputedStyle(btn).color).toBe(expected)
    // The controls pane is a child of the same row and must not be tinted with it
    const pane = row.querySelector(`.pane-content`)
    if (pane) expect(getComputedStyle(pane).color).not.toBe(expected)
  })

  const leaves = (values: number[]) =>
    values.map((value, idx) => ({ label: `abcde`[idx], value }))
  // oxfmt-ignore
  test.each([
    // Clicking a bucket used to zoom *into* it, landing on one meaningless full-viewport
    // cell, because a bucket stands for nodes it does not itself contain. Every child of
    // `thin` is tiny next to the root total; re-rooted on `thin`, they clear the threshold.
    [`a min_fraction bucket`, [{ label: `fat`, value: 900 }, { label: `thin`, children: leaves([40, 30, 30]) }], { min_fraction: 0.1 }, [`a`, `b`, `c`], 1],
    // a rank cap re-applied against the zoom root would make the bucket reappear
    [`a max_children bucket`, [{ label: `p`, children: leaves([5, 4, 3, 2, 1]) }], { max_children: 3 }, [`a`, `b`, `c`, `d`, `e`], 1],
    // a cap on the second level alone: the lone top-level node needs none
    [`a per-depth max_children bucket`, [{ label: `p`, children: leaves([5, 4, 3, 2, 1]) }], { max_children: [0, 3] }, [`a`, `b`, `c`, `d`, `e`], 1],
    // zooming to the data root is a reset, which drops expansions incl. the one just made;
    // the view stays on the root, so on_zoom must not report a zoom-out that never happened
    [`a root-level bucket`, leaves([5, 4, 3, 2, 1]), { max_children: 3 }, [`a`, `b`, `c`, `d`, `e`], 0],
  ] satisfies [string, TreemapNode[], Partial<ComponentProps<typeof Treemap>>, string[], number][])(`clicking %s opens it`, async (_name, data, props, revealed, zoom_calls) => {
    const on_zoom = vi.fn()
    const plot = await mount_sized_treemap({ data, ...props, on_zoom })
    const cell_names = () =>
      [...plot.querySelectorAll(`.cells rect[data-treemap-node-idx]`)].map(
        (rect) => rect.getAttribute(`aria-label`)?.split(`:`)[0] ?? ``,
      )
    const bucket_idx = cell_names().findIndex((name) => name.startsWith(`Other`))
    expect(bucket_idx).toBeGreaterThanOrEqual(0)
    await fire(plot.querySelectorAll(`.cells rect[data-treemap-node-idx]`)[bucket_idx])
    expect(cell_names()).toStrictEqual(expect.arrayContaining(revealed))
    expect(cell_names().some((name) => name.startsWith(`Other`))).toBe(false)
    expect(on_zoom).toHaveBeenCalledTimes(zoom_calls)
  })

  // Zoom-aware bucketing rebuilds the arcs on every zoom, so the tween can no longer
  // tell a zoom from a data swap by array identity - it would classify every zoom as a
  // swap and snap. It compares arc ids instead.
  test(`a zoom still animates when the relayout rebuilt the arcs`, async () => {
    let now = 0
    vi.spyOn(performance, `now`).mockImplementation(() => now)
    // bucketing on: zoom re-runs the layout
    const plot = await mount_sized(Treemap, { data: tree, min_fraction: 0.001 }, size)
    now = 2000 // past the settle window, so a genuine change must animate
    await fire(cell_rect(plot, `A`))
    flushSync()
    // Animating: B has not yet collapsed to zero size on the first frame
    expect(shown_idxs(plot)).toContain(IDX.B)
  })

  test(`a zoom inside the settle window does not make the next zoom-out snap`, async () => {
    let now = 0
    vi.spyOn(performance, `now`).mockImplementation(() => now)
    const plot = await mount_sized(Treemap, { data: tree }, size) // default 400ms zoom tween
    now = 100 // still settling: this zoom snaps by design
    await fire(cell_rect(plot, `A`))
    expect(shown_idxs(plot)).toStrictEqual([IDX.A2, IDX.A1])
    now = 2000
    plot.querySelector<HTMLButtonElement>(`.breadcrumb`)?.click() // 'all'
    flushSync()
    // animated: B (zero-size while zoomed into A) is not rendered on the first frame
    expect(shown_idxs(plot)).not.toContain(IDX.B)
  })

  // The chrome takes its color from the settled tiling: zooming out of leaf B, the corner's
  // A is still collapsed on the tween's first frame but already tints the chrome
  test(`chrome color follows the settled tiling through a zoom tween`, async () => {
    let now = 0
    vi.spyOn(performance, `now`).mockImplementation(() => now)
    // a dark B tints the chrome white while it fills the view, A's red tints it black
    const data = [tree[0], { ...tree[1], color: `#20306e` }]
    const plot = await mount_sized(Treemap, { data, zoom_root_id: `B` }, size)
    const chrome_color = () =>
      query(plot, `.header-controls`).style.getPropertyValue(`--chart-chrome-color`)
    expect(chrome_color()).toBe(`white`)
    now = 2000
    plot.querySelector<HTMLButtonElement>(`.breadcrumb`)?.click() // 'all'
    flushSync()
    expect(shown_idxs(plot)).not.toContain(IDX.A)
    expect(chrome_color()).toBe(`black`)
  })

  // oxfmt-ignore
  test.each([
    { name: `zoom_root_id re-roots the view`, props: { zoom_root_id: `A` }, expected: [IDX.A2, IDX.A1] },
    { name: `stale zoom_root_id falls back to the root`, props: { zoom_root_id: `ghost` }, expected: [IDX.A, IDX.A2, IDX.A1, IDX.B] },
    { name: `leaf zoom_root_id renders that leaf full-viewport`, props: { zoom_root_id: `B` }, expected: [IDX.B], min_cell_width: 400 },
    { name: `max_depth limits rendered levels below the zoom root`, props: { max_depth: 1 }, expected: [IDX.A, IDX.B] },
  ])(`$name`, async ({ props, expected, min_cell_width }) => {
    const plot = await mount_sized_treemap(props)
    expect(shown_idxs(plot)).toStrictEqual(expected)
    if (min_cell_width) {
      const width = Number(plot.querySelector(`.cells rect`)?.getAttribute(`width`))
      expect(width).toBeGreaterThan(min_cell_width)
    }
  })

  test.each([
    [
      `breadcrumb 'all'`,
      (plot: HTMLElement): Promise<void> => fire(plot.querySelector(`.breadcrumb`)),
    ],
    [`Escape key`, (_plot: HTMLElement): Promise<void> => fire(globalThis, keydown(`Escape`))],
    [
      `background double-click on the svg`,
      // role selector: plot.querySelector('svg') would match an icon svg in the
      // header-controls buttons, not the chart
      (plot: HTMLElement): Promise<void> =>
        fire(plot.querySelector(`svg[role="application"]`), mouse(`dblclick`)),
    ],
  ] as const)(`%s zooms a depth-1 view back to the root`, async (_trigger, zoom_out) => {
    const plot = await mount_sized_treemap({ zoom_root_id: `A` })
    expect(n_cells(plot)).toBe(2)
    // Escape only fires when interacting with the chart: focus a cell first
    plot.querySelector<SVGRectElement>(`.cells rect[tabindex="0"]`)?.focus()
    await zoom_out(plot)
    expect(n_cells(plot)).toBe(4)
    expect(plot.querySelector(`.breadcrumbs`)).toBeNull()
  })

  test(`branch cells show header labels, leaves centered ones; show_labels=false none`, async () => {
    const plot = await mount_sized_treemap({ padding_top: 18 })
    const labels = [...plot.querySelectorAll(`.cell-label`)]
    const texts = labels.map((lbl) => lbl.textContent?.trim())
    expect(texts).toStrictEqual(expect.arrayContaining([`A`, `A1`, `A2`, `B`]))
    const header = labels.find((lbl) => lbl.textContent?.trim() === `A`)
    expect(header?.classList.contains(`header`)).toBe(true)
    const leaf = labels.find((lbl) => lbl.textContent?.trim() === `B`)
    expect(leaf?.classList.contains(`header`)).toBe(false)
    // exported labels carry their own baseline: WebKit tspans don't inherit the <text>'s
    const svg = query<SVGSVGElement>(plot, `svg:has(.cells)`)
    const exported = await (await export_figure(svg, { format: `svg` })).text()
    const lines = exported.match(/<tspan[^>]*>/g)
    expect(lines).toHaveLength(labels.length)
    expect(lines?.every((line) => line.includes(`dominant-baseline="central"`))).toBe(true)
    const unlabeled = await mount_sized_treemap({ show_labels: false, value_labels: `always` })
    expect(unlabeled.querySelectorAll(`.cell-label`)).toHaveLength(0)
  })

  test.each([
    [`never`, `always`, `100 LOC`, `60 LOC`],
    [1, `always`, `10% · 100 LOC`, `60 LOC`],
    [`always`, 1, `10% · 100 LOC`, `100%`],
    [2, `never`, `10%`, `100%`],
  ] as const)(
    `metric_labels=%s and value_labels=%s use independent absolute depths`,
    async (metric_labels, value_labels, parent, child) => {
      const plot = await mount_sized_treemap({
        data: [
          {
            label: `dir`,
            children: [
              { label: `one`, value: 60, metadata: { coverage: [1, 1] } },
              { label: `zero`, value: 40, metadata: { coverage: [0, 9] } },
            ],
          },
        ],
        color_values: {
          key: `coverage`,
          format: `.2%`,
          ratio: { unit: `statements`, items: `files` },
        },
        color_bar: null,
        metric_labels,
        value_labels,
        value_unit: `LOC`,
      })
      const detail = (idx: number) =>
        query(plot, `.cell-label[data-treemap-node-idx="${idx}"] .label-detail`).textContent
      expect(detail(1)).toBe(parent)
      expect(detail(2)).toBe(child)
      await fire(query(plot, `.cells rect`), mouse(`click`))
      expect(plot.querySelector(`.breadcrumb`)).not.toBeNull()
      expect(detail(2)).toBe(child)
    },
  )

  test(`required details can fit the single-line name when the larger wrapped name crowds them out`, async () => {
    const plot = await mount_sized(
      Treemap,
      {
        data: [{ label: `ab_cd`, value: 363, metadata: { rate: 0.9924 } }],
        color_values: { key: `rate`, format: `.2%` },
        color_bar: null,
        metric_labels: `always`,
        value_labels: `always`,
        value_unit: `LOC`,
        label_max_font_size: 18,
      },
      { ...size, width: 24, height: 27 },
    )
    expect(
      [...plot.querySelectorAll(`.cell-label tspan`)].map((line) => line.textContent),
    ).toStrictEqual([`ab_cd`, `99.24%`, `363 LOC`])
  })

  test.each([`shrink`, `hide`, `clip`] as const)(
    `auto fills spare space below the name without shrinking or clipping it (%s)`,
    async (label_fit) => {
      const plot = await mount_sized_treemap({
        data: [{ label: `xyz`, value: 363, metadata: { score: 0.9924 } }],
        color_values: { key: `score`, format: `.2%` },
        color_bar: null,
        metric_labels: `auto`,
        value_labels: `auto`,
        value_unit: `LOC`,
        label_max_font_size: 18,
        label_fit,
      })
      const label = () => query(plot, `.cell-label`)
      const lines = () =>
        [...label().querySelectorAll(`tspan`)].map((line) => line.textContent)
      const both = [`xyz`, `99.24% · 363 LOC`]
      expect(query(plot, `.cells rect`).getAttribute(`aria-label`)).toBe(
        `xyz: 363 LOC, score: 99.24%`,
      )
      const detail = () => query(plot, `.label-detail`)
      expect(lines()).toStrictEqual(both)
      expect(detail().getAttribute(`font-weight`)).toBe(`300`)
      expect(detail().getAttribute(`font-size`)).toBe(`12`)
      for (const [width, height, expected] of [
        [50, 30, [`xyz`]],
        [50, 40, [`xyz`, `99.24%`]],
        [80, 90, [`xyz`, `99.24%`, `363 LOC`]],
        [127, 39, both],
        [119, 35, both],
        [35, 119, both],
      ] as const) {
        await resize_element(plot, width, height)
        trigger_resize_observer(plot)
        await tick()
        expect(lines()).toStrictEqual(expected)
        expect(label().getAttribute(`font-size`)).toBe(`18`)
        expect(label().hasAttribute(`transform`)).toBe(width === 35)
        if (Math.min(width, height) === 35) {
          // 31 px after margins, with a 1.1 line height for the name and detail.
          expect(Number(detail().getAttribute(`font-size`))).toBeCloseTo(31 / 1.1 - 18, 9)
        }
      }
    },
  )

  test.each([
    [`the header strip is absent`, { padding_top: 0, label_fit: `hide` }],
    [
      `its font is taller than the header strip`,
      { padding_top: 12, parent_label_font_size: 30, label_fit: `hide` },
    ],
  ] as const)(`hide mode drops a parent label when %s`, async (_reason, props) => {
    const plot = await mount_sized_treemap({ ...props })
    const texts = [...plot.querySelectorAll(`.cell-label`)].map((label) =>
      label.textContent?.trim(),
    )
    expect(texts).not.toContain(`A`) // branch label suppressed
    expect(texts).toStrictEqual(expect.arrayContaining([`A1`, `A2`, `B`])) // leaves keep theirs
  })

  test(`formatted labels refit when a wider web font loads`, async () => {
    const fonts = Promise.withResolvers<undefined>()
    const original = Object.getOwnPropertyDescriptor(document, `fonts`)
    Object.defineProperty(document, `fonts`, {
      configurable: true,
      value: { ready: fonts.promise },
    })
    let width = 50
    mock_canvas_context({ measureText: () => ({ width }) })
    try {
      const plot = await mount_sized_treemap({
        data: [{ label: `webfont`, value: 1 }],
        label_formatter: () => `formatted webfont label`,
      })
      expect(plot.querySelector(`.cell-label`)).not.toBeNull()
      width = 600
      fonts.resolve(undefined)
      await vi.waitFor(() => expect(plot.querySelector(`.cell-label`)).toBeNull())
    } finally {
      if (original) Object.defineProperty(document, `fonts`, original)
      else Reflect.deleteProperty(document, `fonts`)
      vi.restoreAllMocks()
      clear_text_metrics_cache()
    }
  })

  test(`label_formatter renders styled lines without replacing cell interactions`, async () => {
    const label_formatter = vi.fn((arc: TreemapArc) => [
      {
        text: arc.label_path.join(`/`),
        class: `path-line`,
        font_scale: 0.6,
        font_weight: 300,
        opacity: 0.7,
      },
      { text: arc.label ?? `${arc.id}`, class: `name-line`, font_weight: 700 },
    ])
    const plot = await mount_sized_treemap({
      label_fit: `clip`,
      label_formatter,
      max_depth: 1,
      value_labels: `always`,
    })
    expect(label_formatter.mock.calls.map(([arc]) => arc.label)).toStrictEqual([`A`, `B`])
    await fire(cell_rect(plot, `A`))
    expect(plot.querySelector(`.label-detail`)).toBeNull()
    expect(label_formatter).toHaveBeenCalledTimes(4) // A2 and A1 only once revealed
    const a1_label = [...plot.querySelectorAll<SVGTextElement>(`.cell-label`)].find(
      (label) => label.querySelector(`.name-line`)?.textContent === `A1`,
    )
    expect(a1_label?.querySelector(`.path-line`)?.textContent).toBe(`A/A1`)
    expect(a1_label?.querySelector(`.path-line`)?.getAttribute(`font-weight`)).toBe(`300`)
    expect(a1_label?.querySelector(`.path-line`)?.getAttribute(`opacity`)).toBe(`0.7`)
    expect(a1_label?.querySelector(`.name-line`)?.getAttribute(`font-weight`)).toBe(`700`)
    expect(cell_rect(plot, `A1`).getAttribute(`role`)).toBe(`button`)
    expect(cell_rect(plot, `A1`).getAttribute(`aria-label`)).toBe(`A1: 4`)
    // hovering a label tspan reaches the underlying cell via event delegation
    await fire(a1_label?.querySelector(`.name-line`), mouse(`mousemove`))
    expect(plot.querySelector(`.plot-tooltip`)).not.toBeNull()
  })

  const long_label = `very-long-label-`.repeat(100)
  test.each([
    [`hide drops overflowing labels`, `hide`, long_label, 30, null],
    [
      `default shrink omits a label that cannot fit at the minimum`,
      undefined,
      long_label,
      30,
      null,
    ],
    [`clip keeps the maximum for overflow`, `clip`, long_label, 30, `30`],
    [`shrink grows labels to the maximum`, `shrink`, `large`, 32, `32`],
  ] as const)(`%s`, async (_name, label_fit, label_text, label_max_font_size, font_size) => {
    const plot = await mount_sized_treemap({
      data: [{ label: label_text, value: 1 }],
      label_fit,
      label_formatter: (arc: TreemapArc) => arc.label,
      label_min_font_size: 6,
      label_max_font_size,
    })
    const label = plot.querySelector<SVGTextElement>(`.cell-label`)
    expect(label?.getAttribute(`font-size`) ?? null).toBe(font_size)
    const clip_path = label?.parentElement?.getAttribute(`clip-path`) ?? null
    if (label_fit === `clip`) expect(clip_path).toContain(`treemap-label-clip`)
    else expect(clip_path).toBeNull()
  })

  test(`shrink wraps a centered identifier and restores a single line after resize`, async () => {
    const plot = await mount_sized_treemap({
      data: [{ label: `default_keys`, value: 1 }],
      label_min_font_size: 9,
      label_max_font_size: 18,
    })
    const label = () => query(plot, `.cell-label`)
    expect(label().querySelectorAll(`tspan`)).toHaveLength(1)
    await resize_element(plot, 60, 42)
    trigger_resize_observer(plot)
    await tick()
    expect(
      [...label().querySelectorAll(`tspan`)].map((line) => line.textContent),
    ).toStrictEqual([`default_`, `keys`])
    expect(Number(label().getAttribute(`font-size`))).toBeCloseTo(54 / (0.6 * 8), 9)
    expect(plot.querySelector(`clipPath`)).toBeNull()
    await resize_element(plot, 500, 360)
    trigger_resize_observer(plot)
    await tick()
    expect(label().querySelectorAll(`tspan`)).toHaveLength(1)
    expect(label().getAttribute(`font-size`)).toBe(`18`)
  })

  test(`title sits above the cells, which make room for it`, async () => {
    const plain = await mount_sized_treemap()
    expect(plain.querySelector(`.plot-title`)).toBeNull()
    const plot = await mount_sized_treemap({ title: `All nodes`, padding: { t: 8 } })
    expect(query(plot, `.plot-title-text`).getAttribute(`aria-label`)).toBe(`All nodes`)
    const baseline = Number(query(plot, `.plot-title-text tspan`).getAttribute(`y`))
    const cells_top = translate_of(query(plot, `g:has(> .cells)`)).y
    expect(baseline).toBeGreaterThan(8)
    expect(cells_top).toBeGreaterThan(baseline)
    // the buttons sit beside the title, not over a cell whose color could hide them
    const { style } = query(plot, `.header-controls`)
    expect(style.getPropertyValue(`--chart-chrome-color`)).toBe(``)
    expect(Number(cell_rect(plot, `B`).getAttribute(`height`))).toBeLessThan(
      Number(cell_rect(plain, `B`).getAttribute(`height`)),
    )
  })

  test.each([``, ` `, {}, { text: `` }])(`blank title %j takes no space`, async (title) => {
    const plot = await mount_sized_treemap({ title })
    expect(translate_of(query(plot, `g:has(> .cells)`)).y).toBe(0)
    const { style } = query(plot, `.header-controls`)
    expect(style.getPropertyValue(`--chart-chrome-color`)).not.toBe(``)
  })

  test(`top-left labels grow with their cell between the base and maximum size`, async () => {
    const plot = await mount_sized_treemap({
      data: [400, 60, 4].map((value) => ({ label: `${value}`, value })),
      label_align: `top-left`,
      label_max_font_size: 24,
    })
    const sizes = [...plot.querySelectorAll(`.cell-label`)].map((label) =>
      Number(label.getAttribute(`font-size`)),
    )
    const [large, medium, small] = sizes
    expect(large).toBe(24)
    expect(medium).toBe(18) // 0.12 * the side length of a square of its area
    expect(small).toBe(11)
  })

  test(`rotated labels use an untransformed clipping wrapper`, async () => {
    const plot = await mount_sized_treemap({
      data: [
        { label: `main`, value: 95 },
        { label: `needle-file.ts`, value: 5 },
      ],
      label_fit: `clip`,
      label_max_font_size: 20,
    })
    const labels = [...plot.querySelectorAll<SVGTextElement>(`.cell-label`)]
    const needle_label = labels.find((label) => label.textContent?.trim() === `needle-file.ts`)
    expect(labels).toHaveLength(n_cells(plot))
    expect(needle_label?.getAttribute(`transform`)).toContain(`rotate(-90`)
    expect(needle_label?.getAttribute(`clip-path`)).toBeNull()
    expect(needle_label?.parentElement?.getAttribute(`clip-path`)).toContain(
      `treemap-label-clip`,
    )
  })

  test(`legend lists depth-1 categories and muting dims the subtree`, async () => {
    const on_item_hover = vi.fn()
    const plot = await mount_sized_treemap({ show_legend: true, legend: { on_item_hover } })
    const legend_items = plot.querySelectorAll(`.legend .legend-item`)
    expect(legend_items).toHaveLength(2) // A, B
    // the caller's hover callback observes alongside the chart's own highlight
    await fire(legend_items[0], mouse(`mouseenter`))
    expect(on_item_hover).toHaveBeenCalledWith(expect.objectContaining({ series_idx: 0 }))
    await fire(legend_items[0], mouse(`click`))
    expect(cell_rect(plot, `A`).getAttribute(`fill-opacity`)).toBe(`0.12`)
    expect(cell_rect(plot, `A1`).getAttribute(`fill-opacity`)).toBe(`0.12`)
    expect(cell_rect(plot, `B`).getAttribute(`fill-opacity`)).toBe(`1`)
  })

  test(`color_values colors cells by metric and shows a colorbar`, async () => {
    const on_export = vi.fn()
    const color_values = vi.fn((arc: { is_leaf: boolean; value: number }) =>
      arc.is_leaf ? arc.value : null,
    )
    const plot = await mount_sized_treemap({
      on_export,
      color_values,
      color_bar: { title: `count`, orientation: `vertical` },
    })
    const colorbar = query(plot, `.colorbar`)
    await resize_element(colorbar, 80, 150)
    trigger_resize_observer(colorbar)
    await tick()
    const group_x = translate_of(plot.querySelector(`.cells`)?.parentElement).x
    const cell_rects = plot.querySelectorAll<SVGRectElement>(`.cells rect`)
    expect(cell_rects.length).toBeGreaterThan(0)
    const right_edges = [...cell_rects].map(
      (rect) => Number(rect.getAttribute(`x`)) + Number(rect.getAttribute(`width`)),
    )
    const drawable_right = group_x + Math.max(...right_edges)
    // A vertical bar reserves its measured width beside the cells, so the tiling must
    // stop at least that far from the right edge. (Asserted on geometry rather than the
    // inline style: jsdom drops `right: var(...)` declarations entirely.)
    expect(500 - drawable_right).toBeGreaterThanOrEqual(80)
    // branches keep categorical colors, leaves get metric colors
    expect(cell_rect(plot, `A`).getAttribute(`fill`)).toBe(`#e15759`)
    expect(cell_rect(plot, `B`).getAttribute(`fill`)).not.toBe(PLOT_COLORS[0])
    const calls = color_values.mock.calls.length
    const json = await export_via_pane(on_export, `JSON`, plot)
    expect(color_values).toHaveBeenCalledTimes(calls)
    expect(JSON.parse(String(json.data))[0]).toMatchObject({
      metric_key: `count`,
      metric: null,
      children: [{ metric: 6 }, { metric: 4 }],
    })
  })

  test.each([null, { title: `Coverage`, tick_format: `.1%` }])(
    `metadata coloring distinguishes missing data from zero with color bar %j`,
    async (color_bar) => {
      const plot = await mount_sized_treemap({
        data: [
          { label: `A`, value: 5, metadata: { coverage: 0 } },
          { label: `A2`, value: 4 },
          { label: `A1`, value: 3, metadata: { coverage: 2999 / 3000 } },
          { label: `x`, value: 1, metadata: { coverage: 0.2 } },
          { label: `y`, value: 1, metadata: { coverage: 0.8 } },
        ],
        max_children: 3,
        color_values: { key: `coverage`, format: `.2%`, missing_color: `#aaaaaa` },
        metric_labels: `always`,
        color_scale: { scheme: `interpolateViridis`, value_range: [0, 1] },
        color_bar,
      })
      expect(cell_rect(plot, `A`).getAttribute(`fill`)).toBe(`#440154`)
      expect(cell_rect(plot, `A2`).getAttribute(`fill`)).toBe(`#aaaaaa`)
      expect(
        query(plot, `.cell-label[data-treemap-node-idx="1"] .label-detail`).textContent,
      ).toBe(`0%`)
      expect(
        plot.querySelector(`.cell-label[data-treemap-node-idx="2"] .label-detail`),
      ).toBeNull()
      const other = query(plot, `.cells rect[aria-label^="Other"]`)
      expect(other.getAttribute(`fill`)).toBe(`#aaaaaa`)
      for (const [label, expected] of [
        [`A`, `0 %`],
        [`A2`, `No data`],
        [`A1`, `99.97 %`],
      ] as const) {
        await fire(cell_rect(plot, label), mouse(`mousemove`))
        expect(query(plot, `.plot-tooltip`).textContent).toContain(
          `${color_bar?.title ?? `coverage`}: ${expected}`,
        )
      }
    },
  )

  test(`coverage changes use paired totals and keep units accessible with labels hidden`, async () => {
    const on_export = vi.fn()
    const plot = await mount_sized_treemap({
      on_export,
      data: [
        {
          label: `pkg`,
          children: [
            { label: `win`, value: 10, metadata: { rate: [9, 10], base: [1, 2] } },
            { label: `loss`, value: 3, metadata: { rate: [0, 2], base: [4, 8] } },
            { label: `added`, value: 1, metadata: { rate: [1, 1] } },
            { label: `empty`, value: 1, metadata: { rate: [0, 0], base: [90, 90] } },
          ],
        },
      ],
      color_values: {
        key: `rate`,
        baseline_key: `base`,
        format: `+.2f`,
        missing_color: `#aaaaaa`,
        ratio: { unit: `statements`, items: `files` },
      },
      color_scale: { scheme: `interpolateRdYlGn`, symmetric: true },
      color_bar: { title: `Coverage <b>change</b>` },
      value_unit: `LOC`,
      show_labels: false,
    })
    const rect = (label: string) => query(plot, `.cells rect[aria-label^="${label}:"]`)
    // 9/12 - 5/10 = 25 points. The unweighted mean of +40 and -50 is -5.
    expect(rect(`pkg`).getAttribute(`aria-label`)).toBe(
      `pkg: 15 LOC, Coverage change: +25 pp, 5/10 → 9/12 statements, 2 of 4 files compared`,
    )
    expect(rect(`pkg`).getAttribute(`fill`)).toMatch(/^url\(#/)
    expect(rect(`win`).getAttribute(`aria-label`)).toContain(`+40 pp`)
    expect(rect(`loss`).getAttribute(`aria-label`)).toContain(`-50 pp`)
    expect(rect(`win`).getAttribute(`fill`)).not.toBe(rect(`loss`).getAttribute(`fill`))
    for (const name of [`added`, `empty`]) {
      expect(rect(name).getAttribute(`fill`)).toBe(`#aaaaaa`)
      expect(rect(name).getAttribute(`aria-label`)).toContain(`No data`)
    }
    await fire(rect(`pkg`), mouse(`mousemove`))
    expect(query(plot, `.plot-tooltip`).textContent).toContain(
      `+25 pp · 5/10 → 9/12 statements`,
    )
    const csv = await export_via_pane(on_export, `CSV`, plot)
    expect(String(csv.data).split(`\n`)).toStrictEqual(
      expect.arrayContaining([
        `path,depth,value,fraction,value_unit,metric_key,metric,baseline_key,baseline,change_pp,ratio_unit,ratio_items,numerator,denominator,baseline_numerator,baseline_denominator,measured,leaves`,
        `pkg,1,15,1,LOC,rate,0.75,base,0.5,25,statements,files,9,12,5,10,2,4`,
        `pkg / loss,2,3,0.2,LOC,rate,0,base,0.5,-50,statements,files,0,2,4,8,1,1`,
        `pkg / added,2,1,${1 / 15},LOC,rate,,base,,,statements,files,,,,,0,1`,
      ]),
    )
  })

  test(`controls list zero-area files, and JSON distinguishes missing from empty counts`, async () => {
    const on_export = vi.fn()
    const plot = await mount_sized_treemap({
      on_export,
      controls_open: true,
      data: [
        { label: `code`, value: 1, metadata: { rate: [0, 1] } },
        { label: `empty`, value: 0, metadata: { rate: [0, 0] } },
        { label: `missing`, value: 0 },
      ],
      color_values: {
        key: `rate`,
        ratio: { unit: `statements`, items: `files` },
        gaps: { Unmeasured: [`sub/missing.py`], 'No statements': [`empty.py`] },
      },
    })
    expect(n_cells(plot)).toBe(1)
    const details = query<HTMLDetailsElement>(plot, `details`)
    expect(query(details, `summary`).textContent).toBe(`Unmeasured (1)`)
    query(details, `summary`).click()
    expect(details.open).toBe(true)
    expect(query(details, `pre`).textContent).toBe(`sub/missing.py`)
    const json = await export_via_pane(on_export, `JSON`, plot)
    expect(JSON.parse(String(json.data))).toMatchObject([
      { metric: 0, numerator: 0, denominator: 1, measured: 1 },
      { metric: null, numerator: 0, denominator: 0, measured: 1 },
      { metric: null, numerator: null, denominator: null, measured: 0 },
    ])
  })

  test.each([{ format: `.2%` }, { format: `.2p` }, { tick_format: `+.1%` }])(
    `rejects double scaling of percentage-point deltas with %j`,
    async ({ format, tick_format }) => {
      await expect(
        mount_sized_treemap({
          data: [{ label: `delta`, value: 1, metadata: { rate: 0.8, base: 0.7 } }],
          color_values: { key: `rate`, baseline_key: `base`, format },
          color_bar: { tick_format },
        }),
      ).rejects.toThrow(/percentage points/)
    },
  )

  test(`scalar changes keep zero, signs, and missing baselines distinct`, async () => {
    const plot = await mount_sized_treemap({
      data: [
        { label: `same`, value: 3, metadata: { rate: 0, base: 0 } },
        { label: `gain`, value: 2, metadata: { rate: 0.125, base: 0 } },
        { label: `new`, value: 1, metadata: { rate: 1 } },
      ],
      color_values: { key: `rate`, baseline_key: `base`, format: `+.2f` },
      metric_labels: `always`,
      color_bar: null,
    })
    expect(
      [...plot.querySelectorAll(`.label-detail`)].map((line) => line.textContent),
    ).toStrictEqual([`0 pp`, `+12.5 pp`])
    expect(
      query(plot, `.cells rect[aria-label^="new:"]`).getAttribute(`aria-label`),
    ).toContain(`rate change: No data`)
  })

  test(`partial coverage stays visible at max_depth and never rounds to a perfect score`, async () => {
    const on_export = vi.fn()
    const plot = await mount_sized_treemap({
      on_export,
      data: [
        {
          label: `sub`,
          children: [
            { label: `measured`, value: 3, metadata: { coverage: [5, 5] } },
            { label: `missing`, value: 3 },
          ],
        },
        { label: `almost`, value: 4, metadata: { coverage: [29999, 30000] } },
        { label: `tiny`, value: 3, metadata: { coverage: [1, 30000] } },
        ...[1, 2, 3, 4].map((idx) => ({
          label: `zero${idx}`,
          value: 1,
          metadata: { coverage: [0, 5] },
        })),
      ],
      max_depth: 1,
      max_children: 3,
      color_values: {
        key: `coverage`,
        format: `.2%`,
        missing_color: `#aaaaaa`,
        ratio: { unit: `statements`, items: `files` },
      },
      color_scale: { scheme: `interpolateViridis`, value_range: [0.9, 1] },
      color_bar: { tick_format: `.0%` },
    })
    const rect = (label: string) =>
      query<SVGRectElement>(plot, `.cells rect[aria-label^="${label}:"]`)
    expect(rect(`sub`).getAttribute(`fill`)).toMatch(/^url\(#/)
    expect(rect(`Other`).getAttribute(`fill`)).toBe(`#440154`)
    expect(query(plot, `.tick-label`).textContent).toBe(`≤90%`)
    for (const [label, expected] of [
      [`sub`, `100 % · 5/5 statements 1 of 2 files measured`],
      [`almost`, `<100 % · 29999/30000 statements`],
      [`tiny`, `>0 % · 1/30000 statements`],
      [`Other`, `0 % · 0/20 statements 4 of 4 files measured`],
    ]) {
      await fire(rect(label), mouse(`mousemove`))
      expect(query(plot, `.plot-tooltip`).textContent.replaceAll(/\s+/g, ` `)).toContain(
        expected,
      )
    }
    const json = await export_via_pane(on_export, `JSON`, plot)
    expect(JSON.parse(String(json.data))).toContainEqual(
      expect.objectContaining({ label: `Other`, other_count: 4, metric: 0, denominator: 20 }),
    )
  })

  test(`pattern nodes fill from a <pattern> def in the chart's own <defs>`, async () => {
    const patterned: TreemapNode[] = [
      { label: `hatched`, value: 5, pattern: `/` },
      { label: `dotted`, value: 5, pattern: { shape: `dots`, size: 6 } },
      { label: `plain`, value: 5 },
    ]
    const plot = await mount_sized_treemap({ data: patterned, label_align: `top-left` })
    // equal values keep input order -> pre-order node indices 1, 2, 3
    const cell = (node_idx: number) =>
      plot.querySelector(`.cells [data-treemap-node-idx="${node_idx}"]`)
    expect(cell(3)?.getAttribute(`fill`)).toBe(PLOT_COLORS[2])
    const pattern_ids = [1, 2].map((node_idx) => pattern_id_of(cell(node_idx), `treemap`))
    expect(new Set(pattern_ids).size).toBe(2)
    // one <pattern> per distinct spec, each tiled with a bg rect under the texture path
    const defs = plot.querySelectorAll<SVGPatternElement>(`defs pattern`)
    expect([...defs].map((def) => def.id).toSorted()).toStrictEqual(pattern_ids.toSorted())
    for (const def of defs) {
      expect(def.getAttribute(`patternUnits`)).toBe(`userSpaceOnUse`)
      expect(def.querySelector(`rect`)).not.toBeNull()
      expect(def.querySelector(`path`)?.getAttribute(`d`)?.length).toBeGreaterThan(0)
    }
    // "/" is a stroked line tile rotated -45°; dots are a filled tile with no stroke
    const [hatched_def, dotted_def] = pattern_ids.map((identifier) =>
      plot.querySelector(`#${identifier}`),
    )
    expect(hatched_def?.getAttribute(`patternTransform`)).toBe(`rotate(-45)`)
    expect(hatched_def?.querySelector(`path`)?.getAttribute(`fill`)).toBe(`none`)
    expect(dotted_def?.querySelector(`path`)?.getAttribute(`stroke`)).toBe(`none`)
    // patterned cells get a blurred halo in the node color behind the label, plain ones
    // don't; the halo repeats the label's lines but is decorative (no node idx, aria-hidden)
    const halos = [...plot.querySelectorAll<SVGTextElement>(`.cell-label.halo`)]
    expect(halos.map((element) => element.style.fill)).toStrictEqual([
      PLOT_COLORS[0],
      PLOT_COLORS[1],
    ])
    const label_of = (node_idx: number) =>
      plot.querySelector(`.cell-label:not(.halo)[data-treemap-node-idx="${node_idx}"]`)
    for (const [idx, halo] of halos.entries()) {
      expect(halo.classList.contains(`start`)).toBe(true)
      expect(halo.parentElement?.getAttribute(`clip-path`)).toContain(`treemap-label-clip`)
      expect(halo.getAttribute(`aria-hidden`)).toBe(`true`)
      expect(halo.hasAttribute(`data-treemap-node-idx`)).toBe(false)
      expect(halo.nextElementSibling).toBe(label_of(idx + 1))
      expect(halo.textContent).toBe(label_of(idx + 1)?.textContent)
    }
    expect(label_of(3)?.previousElementSibling).toBeNull()
  })
})

test(`Treemap export offers the figure and a node CSV; export_formats narrows it`, async () => {
  const on_export = vi.fn()
  const plot = await mount_sized_treemap({ on_export, export_formats: [`svg`, `csv`] })
  const result = await export_via_pane(on_export, `CSV`, plot)
  expect(result.offered).toStrictEqual([`SVG`, `CSV`])
  expect(result.filename).toBe(`treemap.csv`)
  expect(String(result.data).split(`\n`)).toContain(`A / A2,2,6,0.3`)
  // unnarrowed, the nodes also export as the tree they are, in the shape `data` takes
  const on_json = vi.fn()
  const full = await mount_sized_treemap({ on_export: on_json })
  const json = await export_via_pane(on_json, `JSON`, full)
  expect(json.offered).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `CSV`, `JSON`])
  expect(json.filename).toBe(`treemap.json`)
  expect(JSON.parse(String(json.data))).toStrictEqual([
    {
      label: `A`,
      value: 10,
      fraction: 0.5,
      children: [
        { label: `A2`, value: 6, fraction: 0.3 }, // as drawn: largest first
        { label: `A1`, value: 4, fraction: 0.2 },
      ],
    },
    { label: `B`, value: 10, fraction: 0.5 },
  ])
})
