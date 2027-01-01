// @vitest-environment happy-dom
import { interpolateBlues, interpolateReds } from 'd3-scale-chromatic'
import type { FillGradient, LegendItem } from '#lib/plot/index.ts'
import InsetLegend from '#lib/plot/core/components/InsetLegend.svelte'
import PlotLegend from '#lib/plot/core/components/PlotLegend.svelte'
import {
  symbol as d3_symbol,
  symbolAsterisk,
  symbolCircle,
  symbolCross,
  symbolDiamond,
  symbolPlus,
  symbolSquare,
  symbolStar,
  symbolTimes,
  symbolTriangle,
  symbolWye,
} from 'd3-shape'
import { type ComponentProps, flushSync, mount, tick, unmount } from 'svelte'
import { SvelteSet } from 'svelte/reactivity'
import { describe, expect, test, vi } from 'vite-plus/test'
import { type_into, doc_query, keydown, mouse, trigger_resize_observer } from '../setup.ts'

const legend_item = (
  label: string,
  series_idx: number,
  display_style: LegendItem['display_style'] = {},
  extra: Partial<LegendItem> = {},
): LegendItem => ({ label, visible: true, series_idx, display_style, ...extra })
const mount_legend = (props: Partial<ComponentProps<typeof PlotLegend>> = {}) =>
  mount(PlotLegend, {
    target: document.body,
    props: { series_data: default_series_data, ...props },
  })

const default_series_data: LegendItem[] = [
  legend_item(`Series 1`, 0, {
    symbol_type: `Circle`,
    symbol_color: `red`,
    line_dash: `solid`,
    line_color: `red`,
  }),
  legend_item(
    `Series 2`,
    1,
    { symbol_type: `Square`, symbol_color: `blue`, line_dash: `dashed`, line_color: `blue` },
    { visible: false },
  ),
  legend_item(`Series 3`, 2, { symbol_type: `Triangle`, symbol_color: `green` }), // no line
  legend_item(`Series 4`, 3, { line_dash: `Dotted`, line_color: `purple` }), // no marker
  legend_item(`Series 5 (Varied)`, 4),
]

describe(`PlotLegend`, () => {
  test(`renders distinct clipped color-scale bars with ordinary series toggles`, async () => {
    const on_toggle = vi.fn()
    mount_legend({
      series_data: [
        legend_item(`Blue`, 0, {
          color_scale: { scheme: `interpolateBlues`, palette_range: [0.3, 1] },
        }),
        legend_item(`Red`, 1, { color_scale: `interpolateReds` }),
      ],
      on_toggle,
    })
    const bars = [...document.querySelectorAll(`.color-scale-swatch`)]
    expect(bars).toHaveLength(2)
    const ids = bars.map((bar) => bar.querySelector(`linearGradient`)?.id)
    expect(new Set(ids).size).toBe(2)
    for (const [idx, bar] of bars.entries()) {
      const stops = [...bar.querySelectorAll(`stop`)]
      const interpolate = idx ? interpolateReds : interpolateBlues
      expect(stops[0].getAttribute(`stop-color`)).toBe(interpolate(idx ? 0 : 0.3))
      expect(stops.at(-1)?.getAttribute(`stop-color`)).toBe(interpolate(1))
      expect(bar.querySelector(`rect`)?.getAttribute(`fill`)).toBe(`url(#${ids[idx]})`)
    }
    doc_query(`[aria-label="Toggle visibility for Red"]`).click()
    await tick()
    expect(on_toggle).toHaveBeenCalledWith(1)
  })

  // Each item renders a toggle button whose marker shows its line and/or symbol style
  test.each([
    [0, `true`, false, 2, [`red`, `solid`], `red`],
    [1, `false`, true, 2, [`blue`, `dashed`], `blue`],
    [2, `true`, false, 1, null, `green`],
    [3, `true`, false, 1, [`purple`, `Dotted`], null],
    [4, `true`, false, 0, null, null],
  ] as const)(
    `renders item %i with its marker`,
    (idx, pressed, hidden, svgs, line, symbol) => {
      mount_legend()
      const wrapper = doc_query(`.legend`)
      expect(wrapper.classList.contains(`grouped`)).toBe(false)
      expect(
        wrapper.querySelectorAll(`.legend-group-header, .legend-item.indented`),
      ).toHaveLength(0)
      const items = document.querySelectorAll(`.legend-item`)
      expect(items).toHaveLength(default_series_data.length)

      const item = items[idx]
      const { label } = default_series_data[idx]
      expect(item.classList.contains(`is-hidden`)).toBe(hidden)
      expect(item.getAttribute(`role`)).toBe(`button`)
      expect(item.getAttribute(`tabindex`)).toBe(`0`)
      expect(item.getAttribute(`aria-pressed`)).toBe(pressed)
      expect(item.getAttribute(`aria-label`)).toBe(`Toggle visibility for ${label}`)
      expect(item.querySelector(`.legend-label`)?.textContent).toBe(label)
      expect(item.querySelectorAll(`.legend-marker > svg`)).toHaveLength(svgs)
      const line_el = item.querySelector(`.legend-marker line`)
      if (line) {
        expect(line_el?.getAttribute(`stroke`)).toBe(line[0])
        expect(line_el?.getAttribute(`stroke-dasharray`)).toBe(line[1])
      } else expect(line_el).toBeNull()
      const path = item.querySelector(`.legend-marker path`)
      if (symbol) expect(path?.getAttribute(`fill`)).toBe(symbol)
      else expect(path).toBeNull()
    },
  )

  // Hidden series past the first fold away (a column or wrapped row, not a grid); 1, 3, 5 hidden
  test.each([
    [`a column`, {}, [false, true, false, true, false, true]],
    [`opted out`, { collapse_hidden: false }, Array(6).fill(false)],
    [`a wrapped row`, { wrap: true }, [false, true, false, true, false, true]],
    [`a grid`, { layout: `horizontal`, layout_tracks: 2 }, Array(6).fill(false)],
  ] as const)(`folds hidden series past the first in %s`, (_desc, props, hidden) => {
    const series_data = [0, 1, 2, 3, 4, 5].map((idx) =>
      legend_item(`S${idx}`, idx, {}, { visible: ![1, 3, 5].includes(idx) }),
    )
    mount_legend({ series_data, ...props })
    const items = [...document.querySelectorAll(`.legend-item`)]
    expect(items.map((item) => item.classList.contains(`is-hidden`))).toStrictEqual(
      [0, 1, 2, 3, 4, 5].map((idx) => [1, 3, 5].includes(idx)),
    )
    // the first hidden one (S1) stays out as a hint that more are folded away
    const tucked = hidden.map((is_hidden, idx) => is_hidden && idx !== 1)
    expect(items.map((item) => item.classList.contains(`tucked`))).toStrictEqual(tucked)
  })

  test.each([
    [`horizontal`, 3, undefined, `repeat(3, auto)`, ``, ``],
    // Vertical tracks are rows in one column, filled column-first.
    [`vertical`, 2, undefined, `auto`, `repeat(2, auto)`, `column`],
    [`horizontal`, `auto`, 166, `repeat(2, auto)`, ``, ``],
    [`vertical`, `auto`, 41, `auto`, `repeat(2, auto)`, `column`],
  ] as const)(
    `%s layout with %s tracks`,
    (layout, layout_tracks, available_edge_length, columns, rows, flow) => {
      mount_legend({
        layout,
        layout_tracks,
        available_edge_length,
        ...(layout_tracks === `auto`
          ? { item_extents: default_series_data.map(() => ({ width: 80, height: 20 })) }
          : {}),
      })
      const { style } = doc_query(`.legend`)
      expect(style.gridTemplateColumns).toBe(columns)
      expect(style.gridTemplateRows).toBe(rows)
      expect(style.gridAutoFlow).toBe(flow)
    },
  )

  // active_fill_idx marks only the matching fill item (not the series sharing its index), and
  // hovering a fill item reports it whole (with fill_idx) so the plot can highlight it
  test.each([
    [{ active_series_idx: 1 }, default_series_data, 1, 2, { series_idx: 2 }],
    [
      { active_fill_idx: 1 },
      [
        legend_item(`Series 1`, 0),
        legend_item(`Fill A`, -1, {}, { item_type: `fill`, fill_idx: 0 }),
        legend_item(`Fill B`, -1, {}, { item_type: `fill`, fill_idx: 1 }),
      ],
      2,
      1,
      { item_type: `fill`, fill_idx: 0 },
    ],
  ] as const)(
    `%j marks the active item and reports hovered items`,
    async (active_props, series_data, active_idx, hover_idx, hovered) => {
      const on_item_hover = vi.fn()
      const props = { ...active_props, series_data: [...series_data], on_item_hover }
      const legend = mount_legend(props)
      flushSync() // registers the teardown
      const items = [...document.querySelectorAll(`.legend-item`)]
      expect(items.map((item) => item.classList.contains(`active`))).toStrictEqual(
        items.map((_, idx) => idx === active_idx),
      )
      items[hover_idx].dispatchEvent(mouse(`mouseenter`))
      expect(on_item_hover).toHaveBeenLastCalledWith(expect.objectContaining(hovered))
      items[hover_idx].dispatchEvent(mouse(`mouseleave`))
      expect(on_item_hover).toHaveBeenLastCalledWith(null)
      // Unmounting clears a hover the legend still holds and calls nothing otherwise
      items[hover_idx].dispatchEvent(mouse(`mouseenter`))
      await unmount(legend)
      expect(on_item_hover).toHaveBeenLastCalledWith(null)
      const n_calls = on_item_hover.mock.calls.length
      const unhovered = mount_legend(props)
      flushSync()
      await unmount(unhovered)
      expect(on_item_hover).toHaveBeenCalledTimes(n_calls)
    },
  )

  test(`patterned swatches paint a half-scale tile in the item color, translucent colors included`, () => {
    const series_data: LegendItem[] = [
      legend_item(`Marker`, 0, {
        symbol_type: `Square`,
        symbol_color: `rgba(70, 130, 180, 0.5)`,
        pattern: `/`,
      }),
      legend_item(
        `Fill`,
        -1,
        { fill_color: `steelblue`, pattern: { shape: `dots`, size: 8 } },
        { item_type: `fill`, fill_idx: 0 },
      ),
    ]
    mount_legend({ series_data })
    const [marker_def, fill_def] = document.querySelectorAll(`.legend-item pattern`)
    // 8px tile at legend scale 0.5 -> 4px swatch tile
    expect(marker_def.getAttribute(`width`)).toBe(`4`)
    // a translucent mark color has no known backdrop: the texture inherits instead of throwing
    expect(marker_def.querySelector(`rect`)?.getAttribute(`fill`)).toBe(
      `rgba(70, 130, 180, 0.5)`,
    )
    expect(marker_def.querySelector(`path`)?.getAttribute(`stroke`)).toBe(`currentColor`)
    expect(doc_query(`.legend-item path[fill^="url(#"]`).getAttribute(`fill`)).toBe(
      `url(#${marker_def.id})`,
    )
    // the fill swatch bakes its 0.7 tint into the tile and paints the rect at full opacity
    const swatch = doc_query(`.fill-swatch rect[fill^="url(#"]`)
    expect(swatch.getAttribute(`fill`)).toBe(`url(#${fill_def.id})`)
    expect(swatch.getAttribute(`fill-opacity`)).toBe(`1`)
    expect(fill_def.querySelector(`rect`)?.getAttribute(`fill`)).toBe(
      `rgba(70, 130, 180, 0.7)`,
    )
  })

  // filtering and aria labels go by the text readers see: tags dropped, entities decoded
  test(`filters large legends`, async () => {
    const group = { legend_group: `Fe &amp; O` }
    const series_data = Array.from({ length: 13 }, (_, idx): LegendItem =>
      idx === 10
        ? legend_item(`&alpha;-Fe<sub>2</sub>O<sub>3</sub>`, idx, {}, group)
        : legend_item(idx === 12 ? `<uvw> family` : `Series ${idx}`, idx),
    )
    mount_legend({ series_data })

    const filter = doc_query(`.legend-filter`, HTMLInputElement)
    await type_into(filter, `<uvw>`)
    // a non-markup tag shows as written instead of vanishing
    expect(doc_query(`.legend-label`).textContent).toBe(`<uvw> family`)
    await type_into(filter, `α-fe2`)

    const items = document.querySelectorAll(`.legend-item`)
    expect(items).toHaveLength(1)
    expect(items[0].getAttribute(`aria-label`)).toBe(`Toggle visibility for α-Fe2O3`)
    expect(doc_query(`.group-label`).getAttribute(`aria-label`)).toBe(`Toggle group Fe & O`)
    expect(doc_query(`.group-chevron`).getAttribute(`aria-label`)).toBe(
      `Collapse group Fe & O`,
    )
  })

  // The legend glyph is the plot's own d3 outline: filled symbols carry the color as
  // fill, d3's stroke-only ones (Asterisk, Plus, Times) as stroke
  test.each([
    [`Circle`, symbolCircle, false],
    [`Square`, symbolSquare, false],
    [`Triangle`, symbolTriangle, false],
    [`Cross`, symbolCross, false],
    [`Star`, symbolStar, false],
    [`Diamond`, symbolDiamond, false],
    [`Wye`, symbolWye, false],
    [`Plus`, symbolPlus, true],
    [`Times`, symbolTimes, true],
    [`Asterisk`, symbolAsterisk, true],
  ] as const)(`renders the %s symbol as its d3 path`, (symbol_type, shape, stroke_only) => {
    const data: LegendItem[] = [
      legend_item(`Test ${symbol_type}`, 0, { symbol_type, symbol_color: `#123456` }),
    ]
    mount_legend({ series_data: data })
    const path = doc_query(`.legend-marker > svg > path`, SVGPathElement)
    expect(path.getAttribute(`d`)).toBe(d3_symbol().type(shape).size(50)())
    expect(path.getAttribute(`fill`)).toBe(stroke_only ? `none` : `#123456`)
    expect(path.getAttribute(`stroke`)).toBe(stroke_only ? `#123456` : `none`)
  })

  test(`calls on_toggle with the series_idx on click and Enter/Space (other keys ignored)`, () => {
    const mock_toggle = vi.fn()
    mount_legend({ on_toggle: mock_toggle })
    const items = document.querySelectorAll<HTMLElement>(`.legend-item`)
    items[0].click()
    items[2].click()
    items[1].dispatchEvent(keydown(`Enter`))
    items[3].dispatchEvent(keydown(` `))
    items[0].dispatchEvent(keydown(`a`))
    expect(mock_toggle.mock.calls).toStrictEqual([[0], [2], [1], [3]])
  })

  test(`drags from legend background and removes window listeners on (lost) mouseup`, () => {
    const [on_drag_start, on_drag, on_drag_end] = [vi.fn(), vi.fn(), vi.fn()]
    const on_pointer_inside = vi.fn()
    mount_legend({ on_drag_start, on_drag, on_drag_end, on_pointer_inside })
    const legend = doc_query(`.legend`)
    // the pointer entering and leaving the legend (which holds its placement still)
    legend.dispatchEvent(mouse(`mouseenter`))
    legend.dispatchEvent(mouse(`mouseleave`))
    expect(on_pointer_inside.mock.calls).toStrictEqual([[true], [false]])
    // a right-click never drags (its mouseup can vanish into the context menu)
    legend.dispatchEvent(mouse(`mousedown`, { button: 2 }))
    expect(on_drag_start).not.toHaveBeenCalled()
    legend.dispatchEvent(mouse(`mousedown`))
    flushSync()
    expect(on_drag_start).toHaveBeenCalledTimes(1)
    expect(legend.classList.contains(`is-dragging`)).toBe(true)
    const held_move = () => new MouseEvent(`mousemove`, { buttons: 1 })
    window.dispatchEvent(held_move())
    window.dispatchEvent(held_move())
    expect(on_drag).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new MouseEvent(`mouseup`))
    flushSync()
    expect(on_drag_end).toHaveBeenCalledTimes(1)
    window.dispatchEvent(held_move())
    expect(on_drag).toHaveBeenCalledTimes(2) // listeners gone
    expect(legend.classList.contains(`is-dragging`)).toBe(false)
    // a mouseup released outside the window is lost: the next unheld move ends the drag
    legend.dispatchEvent(mouse(`mousedown`))
    window.dispatchEvent(new MouseEvent(`mousemove`, { buttons: 0 }))
    flushSync()
    expect(on_drag).toHaveBeenCalledTimes(2)
    expect(on_drag_end).toHaveBeenCalledTimes(2)
    expect(legend.classList.contains(`is-dragging`)).toBe(false)
  })

  test(`applies style and item_style`, () => {
    // longhand background-color: happy-dom doesn't parse the background shorthand
    const style = `background-color: black; padding: 15px;`
    mount_legend({ style, item_style: `color: white; margin: 2px;` })
    const { backgroundColor, padding } = doc_query(`.legend`).style
    expect([backgroundColor, padding]).toStrictEqual([`black`, `15px`])
    const { color, margin } = doc_query(`.legend-item`).style
    expect([color, margin]).toStrictEqual([`white`, `2px`])
  })

  // The inset legend of Sankey/ternary/hierarchy charts follows PlotLegendLayer's precedence:
  // the user's legend config overrides props the chart passes, but series_data and handlers
  // stay the chart's (a config built elsewhere may carry keys the LegendConfig type omits)
  test(`InsetLegend config overrides chart props, not the chart's data or handlers`, () => {
    const [on_toggle, user_toggle] = [vi.fn(), vi.fn()]
    const legend = {
      draggable: true,
      on_toggle: user_toggle,
      series_data: [legend_item(`stray`, 9)],
    }
    mount(InsetLegend, {
      target: document.body,
      props: {
        legend,
        measured: false,
        plot_bounds: { x: 0, y: 0, width: 200, height: 100 },
        obstacles: [],
        series_data: default_series_data,
        draggable: false,
        on_toggle,
      },
    })
    expect(doc_query(`.legend`).classList.contains(`draggable`)).toBe(true)
    const labels = [...document.querySelectorAll(`.legend-label`)].map(
      (span) => span.textContent,
    )
    expect(labels).toStrictEqual(default_series_data.map(({ label }) => label))
    document.querySelectorAll<HTMLElement>(`.legend-item`)[1].click()
    expect([on_toggle.mock.calls, user_toggle.mock.calls]).toStrictEqual([[[1]], [[1]]])
  })

  // happy-dom has no layout: give the legend the width a browser would (its content's width,
  // capped by its inline max-width), then report that resize as a ResizeObserver would. A
  // legend wider than the plot used to be centered on it, poking out both sides and widening
  // the page on phones; it also kept its first placement when only its own size changed.
  test.each([100, 253, 520])(
    `InsetLegend with %ipx of content stays inside a 253px-wide plot`,
    (content_width) => {
      const plot_bounds = { x: 60, y: 25, width: 253, height: 300 }
      mount(InsetLegend, {
        target: document.body,
        props: { legend: null, measured: true, plot_bounds, obstacles: [], series_data: [] },
      })
      flushSync() // placed while unmeasured, before it takes its laid-out size
      const legend = doc_query(`.legend`)
      const style_px = (pattern: RegExp) =>
        Number(pattern.exec(legend.getAttribute(`style`) ?? ``)?.groups?.px ?? NaN)
      const max_width = style_px(
        /max-width: min\(var\(--plot-legend-max-width, (?<px>[\d.]+)px\)/,
      )
      expect(max_width).toBe(plot_bounds.width)
      const [width, height] = [Math.min(content_width, max_width), 80]
      for (const key of [`offsetWidth`, `clientWidth`] as const)
        Object.defineProperty(legend, key, { value: width, configurable: true })
      for (const key of [`offsetHeight`, `clientHeight`] as const)
        Object.defineProperty(legend, key, { value: height, configurable: true })
      legend.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width, height })
      trigger_resize_observer(legend)
      flushSync()
      const left = style_px(/(?:^|; )left: (?<px>[-\d.]+)px/)
      expect(left).toBeGreaterThanOrEqual(plot_bounds.x)
      expect(left + width).toBeLessThanOrEqual(plot_bounds.x + plot_bounds.width)
    },
  )

  test.each([1, `auto`] as const)(
    `empty legends keep one CSS track with layout_tracks=%s`,
    (layout_tracks) => {
      mount_legend({ series_data: [], layout_tracks, available_edge_length: 0 })
      const wrapper = doc_query(`.legend`)
      expect(wrapper.querySelector(`.legend-item`)).toBeNull()
      expect(wrapper.querySelector(`.legend-filter`)).toBeNull()
      expect(wrapper.style.gridTemplateRows).toBe(`repeat(1, auto)`)
    },
  )

  describe(`legend groups`, () => {
    const make_grouped_data = (): LegendItem[] => [
      legend_item(`Li-Li`, 0, { line_color: `red` }, { legend_group: `Li₂O` }),
      legend_item(`Li-O`, 1, { line_color: `blue` }, { legend_group: `Li₂O` }),
      legend_item(`O-O`, 2, { line_color: `green` }, { visible: false, legend_group: `Li₂O` }),
      legend_item(`Na-Na`, 3, { line_color: `orange` }, { legend_group: `NaCl` }),
      legend_item(`Na-Cl`, 4, { line_color: `purple` }, { legend_group: `NaCl` }),
      legend_item(`Ungrouped`, 5, { line_color: `gray` }),
    ]

    test.each([
      [`click`, 0, `Li₂O`, [0, 1, 2], undefined],
      [`click`, 0, `Li₂O`, [0, 1, 2], `Li-O`],
      [`dblclick`, 1, `NaCl`, [3, 4], undefined],
      [`Enter`, 0, `Li₂O`, [0, 1, 2], undefined],
      [` `, 1, `NaCl`, [3, 4], undefined],
    ] as const)(
      `group event %s targets group %i: case %#`,
      async (event, group_idx, group, indices, filter_value) => {
        const handler = vi.fn()
        mount_legend({
          series_data: make_grouped_data(),
          filter_threshold: filter_value ? 1 : undefined,
          [event === `dblclick` ? `on_group_double_click` : `on_group_toggle`]: handler,
        })
        if (filter_value) {
          const filter = doc_query(`.legend-filter`, HTMLInputElement)
          await type_into(filter, filter_value)
          expect(document.querySelectorAll(`.legend-item`)).toHaveLength(1)
        }
        const header =
          document.querySelectorAll<HTMLElement>(`.legend-group-header`)[group_idx]
        header
          .querySelector(`.group-label`)
          ?.dispatchEvent(
            event === `click` || event === `dblclick` ? mouse(event) : keydown(event),
          )
        expect(handler).toHaveBeenCalledWith(group, indices)
        expect(header.querySelector(`.group-chevron`)?.classList.contains(`collapsed`)).toBe(
          false,
        )
      },
    )

    test(`group controls toggle collapse and aria labels on click and keyboard, never drag`, async () => {
      const on_drag_start = vi.fn()
      mount_legend({ series_data: make_grouped_data(), on_drag_start })
      expect(doc_query(`.legend`).classList.contains(`grouped`)).toBe(true)
      expect(document.querySelectorAll(`.legend-item.indented`)).toHaveLength(5)
      const headers = [...document.querySelectorAll(`.legend-group-header`)]
      const group_labels = headers.map(
        (node) => node.querySelector(`.group-label`)?.textContent,
      )
      expect(group_labels).toStrictEqual([`Li₂O`, `NaCl`])
      // Chevron (expansion) and label (visibility) are sibling controls, never nested
      expect(document.querySelectorAll(`[role="button"] [role="button"]`)).toHaveLength(0)
      const label = doc_query(`.group-label`)
      expect(label.getAttribute(`role`)).toBe(`button`)
      expect(label.getAttribute(`aria-pressed`)).toBe(`true`)
      expect(label.getAttribute(`aria-label`)).toBe(`Toggle group Li₂O`)
      const chevron = doc_query(`.group-chevron`)
      expect(chevron.getAttribute(`tabindex`)).toBe(`0`)
      expect(chevron.getAttribute(`aria-expanded`)).toBe(`true`)
      expect(chevron.classList.contains(`collapsed`)).toBe(false)
      expect(chevron.getAttribute(`aria-label`)).toBe(`Collapse group Li₂O`)
      expect(document.querySelectorAll(`.legend-item`)).toHaveLength(6)
      chevron.dispatchEvent(mouse(`mousedown`))
      expect(on_drag_start).not.toHaveBeenCalled()
      chevron.dispatchEvent(mouse(`click`))
      await tick()
      expect(chevron.classList.contains(`collapsed`)).toBe(true)
      expect(chevron.getAttribute(`aria-expanded`)).toBe(`false`)
      expect(chevron.getAttribute(`aria-label`)).toBe(`Expand group Li₂O`)
      expect(document.querySelectorAll(`.legend-item`)).toHaveLength(3) // 6 - 3 Li₂O items
      chevron.dispatchEvent(keydown(`Enter`))
      await tick()
      expect(chevron.classList.contains(`collapsed`)).toBe(false)
      expect(chevron.getAttribute(`aria-label`)).toBe(`Collapse group Li₂O`)
      expect(document.querySelectorAll(`.legend-item`)).toHaveLength(6)
    })

    test.each([`click`, `Enter`, `dblclick`] as const)(
      `group_click collapse: header %s only toggles expansion`,
      async (event) => {
        const on_group_toggle = vi.fn()
        const on_group_double_click = vi.fn()
        const collapsed_groups = new SvelteSet<string>()
        mount_legend({
          series_data: make_grouped_data(),
          group_click: `collapse`,
          collapsed_groups,
          on_group_toggle,
          on_group_double_click,
        })
        const header = doc_query(`.legend-group-header`)
        expect(header.getAttribute(`role`)).toBe(`button`)
        expect(header.getAttribute(`aria-expanded`)).toBe(`true`)
        expect(document.querySelectorAll(`[role="button"] [role="button"]`)).toHaveLength(0)
        header.dispatchEvent(event === `Enter` ? keydown(event) : mouse(event))
        await tick()
        expect(collapsed_groups.has(`Li₂O`)).toBe(event !== `dblclick`)
        expect(on_group_toggle).not.toHaveBeenCalled()
        expect(on_group_double_click).not.toHaveBeenCalled()
      },
    )

    test(`collapsed_groups prop controls initial collapse state`, async () => {
      const collapsed = new SvelteSet([`Li₂O`])
      mount_legend({ series_data: make_grouped_data(), collapsed_groups: collapsed })
      const chevrons = document.querySelectorAll(`.group-chevron`)
      expect(chevrons[0].classList.contains(`collapsed`)).toBe(true) // Li₂O
      expect(chevrons[1].classList.contains(`collapsed`)).toBe(false) // NaCl
      expect(document.querySelectorAll(`.legend-item`)).toHaveLength(3) // NaCl 2 + ungrouped 1
      // clicking the chevron updates the bound set
      chevrons[0].dispatchEvent(mouse(`click`))
      await tick()
      expect(collapsed.has(`Li₂O`)).toBe(false)
      expect(document.querySelectorAll(`.legend-item`)).toHaveLength(6)
    })

    // only a group whose members are all hidden gets the hidden class
    test.each([
      [[false, false], true],
      [[false, true], false],
    ])(`group header with visibilities %j: hidden=%s`, (visibilities, expected_hidden) => {
      const data: LegendItem[] = visibilities.map((vis, idx) =>
        legend_item(`Item${idx}`, idx, {}, { visible: vis, legend_group: `Group` }),
      )
      mount_legend({ series_data: data })
      expect(doc_query(`.legend-group-header`).classList.contains(`is-hidden`)).toBe(
        expected_hidden,
      )
    })
  })

  describe(`fill region legend items`, () => {
    // fill items use fill_idx instead of series_idx
    const fill_item = (
      display_style: LegendItem[`display_style`],
      extra: Partial<LegendItem> = {},
    ): LegendItem =>
      legend_item(`Fill`, -1, display_style, {
        item_type: `fill`,
        fill_idx: 0,
        fill_source_type: `fill_region`,
        fill_source_idx: 0,
        ...extra,
      })
    const fill_series_data: LegendItem[] = [
      legend_item(`Data Series`, 0, { symbol_type: `Circle`, symbol_color: `blue` }),
      fill_item(
        { fill_color: `steelblue`, fill_opacity: 0.3, edge_color: `darkblue` },
        { label: `Fill Region` },
      ),
      fill_item(
        { fill_color: `red`, fill_opacity: 0.5 },
        { label: `Hidden Fill`, visible: false, fill_idx: 1, fill_source_idx: 1 },
      ),
    ]

    test(`fill swatches style and hide; fill items route click/Enter/dblclick to fill handlers`, () => {
      const [on_toggle, on_fill_toggle, on_fill_double_click] = [vi.fn(), vi.fn(), vi.fn()]
      const handlers = { on_toggle, on_fill_toggle, on_fill_double_click }
      mount_legend({ series_data: fill_series_data, ...handlers })
      const items = [...document.querySelectorAll<HTMLElement>(`.legend-item`)]
      const has_class = (name: string) => items.map((item) => item.classList.contains(name))
      expect(has_class(`fill-item`)).toStrictEqual([false, true, true])
      expect(has_class(`is-hidden`)).toStrictEqual([false, false, true])
      expect(items[0].querySelector(`.fill-swatch`)).toBeNull()
      const rect = items[1].querySelector(`.fill-swatch rect`)
      expect(rect?.getAttribute(`fill`)).toBe(`rgb(70, 130, 180)`)
      expect(rect?.getAttribute(`stroke`)).toBe(`darkblue`)
      items[0].click()
      expect(on_toggle).toHaveBeenCalledExactlyOnceWith(0)
      expect(on_fill_toggle).not.toHaveBeenCalled()
      // fill items report their source type and index, on click and on Enter alone
      items[1].click()
      expect(on_fill_toggle).toHaveBeenCalledExactlyOnceWith(`fill_region`, 0)
      items[1].dispatchEvent(keydown(`Enter`))
      expect(on_fill_toggle).toHaveBeenCalledTimes(2)
      expect(on_fill_toggle).toHaveBeenLastCalledWith(`fill_region`, 0)
      items[1].dispatchEvent(mouse(`dblclick`))
      expect(on_fill_double_click).toHaveBeenCalledExactlyOnceWith(`fill_region`, 0)
      expect([on_toggle, on_fill_toggle].map((spy) => spy.mock.calls.length)).toStrictEqual([
        1, 2,
      ])
    })

    // plot fills bake translucency into the color; the chip forces it opaque (fill-opacity
    // can't override the color's own alpha) so different fill colors stay distinguishable
    test.each([
      [`rgba(52, 152, 219, 0.15)`, `rgb(52, 152, 219)`, 0.15],
      [`#2ecc71`, `rgb(46, 204, 113)`, 0.15],
      [`green`, `rgb(0, 128, 0)`, undefined],
    ] as const)(
      `fill swatch renders %s opaque so colors stay distinct`,
      (fill_color, expected, fill_opacity) => {
        mount_legend({ series_data: [fill_item({ fill_color, fill_opacity })] })
        const rect = doc_query(`.fill-swatch rect`)
        expect(rect.getAttribute(`fill`)).toBe(expected)
        expect(rect.getAttribute(`fill-opacity`)).toBe(`0.7`)
        expect(rect.getAttribute(`stroke`)).toBe(`none`)
      },
    )

    test.each<[FillGradient, string, number, Record<string, string>]>([
      [
        {
          type: `linear`,
          angle: 90,
          stops: [
            [0, `red`],
            [0.5, `yellow`],
            [1, `green`],
          ],
        },
        `yellow`,
        3,
        { gradientTransform: `rotate(90, 0.5, 0.5)` },
      ],
      [
        {
          type: `radial`,
          center: { x: 0.3, y: 0.7 },
          stops: [
            [0, `white`],
            [1, `black`],
          ],
        },
        `gray`,
        5,
        { cx: `0.3`, cy: `0.7` },
      ],
    ])(`renders gradient swatch %j`, (gradient, fill_color, fill_idx, attributes) => {
      mount_legend({
        series_data: [fill_item({ fill_color, fill_gradient: gradient }, { fill_idx })],
      })
      const element = doc_query(`${gradient.type}Gradient`)
      // IDs include an instance token and the fill index; the chip must reference that exact ID.
      expect(element.id).toMatch(new RegExp(`^legend-grad-.+-${fill_idx}$`))
      expect(doc_query(`.fill-swatch rect`).getAttribute(`fill`)).toBe(`url(#${element.id})`)
      for (const [name, value] of Object.entries(attributes))
        expect(element.getAttribute(name)).toBe(value)
      const stops = element.querySelectorAll(`stop`)
      expect(stops).toHaveLength(gradient.stops.length)
      for (const [idx, [offset, color]] of gradient.stops.entries()) {
        expect(stops[idx].getAttribute(`offset`)).toBe(`${offset * 100}%`)
        expect(stops[idx].getAttribute(`stop-color`)).toBe(color)
      }
    })
  })
})
