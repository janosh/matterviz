import ReferenceLine from '#lib/plot/core/components/ReferenceLine.svelte'
import type { Vec4 } from '#lib/math.ts'
import type { RefLine } from '#lib/plot/index.ts'
import { create_reference_annotation_candidates } from '#lib/plot/core/reference-line.ts'
import { scaleLog } from 'd3-scale'
import { flushSync, mount } from 'svelte'
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { doc_query } from '../setup.ts'

const query_all = <T extends Element>(selector: string): T[] =>
  Array.from(document.querySelectorAll<T>(selector))

describe(`ReferenceLine`, () => {
  const x_scale = (val: number) => 50 + (val / 100) * 700 // 0-100 -> 50-750
  const y_scale = (val: number) => 550 - (val / 100) * 500 // 0-100 -> 550-50 (inverted)
  const axes = { x_min: 0, x_max: 100, y_min: 0, y_max: 100, x_scale, y_scale }
  const horizontal_endpoints: Vec4 = [x_scale(0), y_scale(50), x_scale(100), y_scale(50)]

  // Mount into the pre-created <svg> with shared axes; extra overrides per test
  const mount_line = (
    ref_line: RefLine,
    extra: Record<string, unknown> = {},
  ): SVGSVGElement => {
    const target = doc_query<SVGSVGElement>(`svg`)
    mount(ReferenceLine, {
      target,
      props: { ref_line, line_idx: 0, axes, clip_path_id: `test-clip`, ...extra },
    })
    return target
  }

  const visible_line = (): SVGLineElement | undefined =>
    query_all<SVGLineElement>(`line`).find(
      (line) => line.getAttribute(`stroke`) !== `transparent`,
    )
  const annotation_xy = (): [number, number] => {
    const text = doc_query(`text`)
    return [Number(text.getAttribute(`x`)), Number(text.getAttribute(`y`))]
  }

  beforeEach(() => {
    document.body.innerHTML = `<div style="width: 800px; height: 600px"><svg width="800" height="600"></svg></div>`
  })

  test.each([
    [`none`, {}, {}],
    [`stroke`, { on_click: vi.fn() }, {}],
    [`stroke`, {}, { on_hover: vi.fn() }],
    [`stroke`, { hover_style: { width: 4 } }, {}],
    [`stroke`, { on_hover: vi.fn() }, {}],
    [`stroke`, { tooltip: `n = 50` }, {}],
  ])(
    `its hit area and annotation take pointer events (%s), and it highlights, only where that does something`,
    (events, line, extra) => {
      const annotation = { text: `Target` }
      const [annotation_placement] = create_reference_annotation_candidates(
        horizontal_endpoints,
        annotation,
      )
      mount_line(
        { type: `horizontal`, y: 50, annotation, ...line },
        { annotation_placement, ...extra },
      )
      const hit_area = doc_query<SVGLineElement>(`line[stroke="transparent"]`)
      expect(hit_area.style.pointerEvents).toBe(events)
      expect(doc_query<SVGTextElement>(`text`).style.pointerEvents).toBe(
        events === `none` ? `none` : `auto`,
      )
      if (events === `none`) return
      const group = doc_query(`.reference-line`)
      for (const [type, highlighted] of [
        [`mouseenter`, true],
        [`mouseleave`, false],
      ] as const) {
        group.dispatchEvent(new MouseEvent(type))
        flushSync()
        expect(group.classList.contains(`hovered`)).toBe(highlighted)
      }
    },
  )

  // Expected endpoint attributes of the visible line, in pixels
  test.each<{ ref_line: RefLine; expected: Record<string, number> }>([
    { ref_line: { type: `horizontal`, y: 50 }, expected: { y1: y_scale(50) } },
    { ref_line: { type: `vertical`, x: 50 }, expected: { x1: x_scale(50) } },
    {
      ref_line: { type: `horizontal`, y: 50, x_span: [20, 80] },
      expected: { x1: x_scale(20), x2: x_scale(80) },
    },
    {
      // slope 1 / intercept 0 through the two points extends across the whole axes rect
      ref_line: { type: `line`, p1: [20, 20], p2: [80, 80] },
      expected: { x1: x_scale(0), y1: y_scale(0), x2: x_scale(100), y2: y_scale(100) },
    },
  ])(`renders $ref_line.type line at the scaled position`, ({ ref_line, expected }) => {
    mount_line(ref_line)
    expect(doc_query(`.reference-line`)).toBeInstanceOf(SVGGElement)
    expect(query_all(`line`)).toHaveLength(2) // Hit area + visible line
    for (const [attr, value] of Object.entries(expected)) {
      expect(Number(visible_line()?.getAttribute(attr) ?? `0`)).toBeCloseTo(value, 0)
    }
  })

  test.each([
    // black fills left of the middle, where the shaft runs, white ones to the right
    [`unset colors contrast`, {}, {}, `white`, `white`],
    [`own line color`, { color: `teal` }, {}, `teal`, `teal`],
    [`own annotation color`, {}, { color: `teal` }, `white`, `teal`],
    [`text on its own background`, {}, { background: `#eee` }, `white`, `currentColor`],
  ])(`over a heatmap: %s`, (_name, style, text_style, line_color, text_color) => {
    const annotation = { text: `note`, ...text_style }
    const mid_line: Vec4 = [x_scale(10), y_scale(50), x_scale(30), y_scale(50)]
    const [annotation_placement] = create_reference_annotation_candidates(mid_line, annotation)
    const fill_at = (x: number) => (x < 400 ? `black` : `white`)
    mount_line(
      { type: `segment`, p1: [10, 50], p2: [30, 50], arrow: `end`, style, annotation },
      { annotation_placement, fill_at },
    )
    expect(visible_line()?.getAttribute(`stroke`)).toBe(line_color)
    expect(doc_query(`path.arrowheads`).getAttribute(`fill`)).toBe(line_color)
    expect(doc_query(`text`).getAttribute(`fill`)).toBe(text_color)
    expect(query_all(`.halo`)).toHaveLength(0)
  })

  test(`a diagonal bent by a log axis contrasts with the fills along its curve`, () => {
    const log_scale = scaleLog().domain([1, 1000]).range([550, 50])
    const log_axes = { ...axes, y_min: 1, y_max: 1000, y_scale: log_scale }
    // black above the straight chord between its ends, where the curve runs
    const fill_at = (x: number, y: number) => {
      const chord = 550 - (500 * (x - x_scale(0))) / (x_scale(100) - x_scale(0))
      return y < chord - 1 ? `black` : `white`
    }
    mount_line({ type: `diagonal`, slope: 9.99, intercept: 1 }, { axes: log_axes, fill_at })
    expect(query_all(`path`).at(-1)?.getAttribute(`stroke`)).toBe(`white`)
  })

  test(`a line under 4 px long contrasts with the fill between its ends`, () => {
    const [start, end] = [x_scale(10), x_scale(10.4)]
    const fill_at = (x: number) => (x > start && x < end ? `black` : null)
    mount_line({ type: `segment`, p1: [10, 50], p2: [10.4, 50] }, { fill_at })
    expect(visible_line()?.getAttribute(`stroke`)).toBe(`white`)
  })

  test(`a line over dark and light fills gets a halo`, () => {
    const fill_at = (x: number) => (x < 500 ? `black` : `white`)
    mount_line({ type: `horizontal`, y: 50 }, { fill_at })
    const strokes = query_all(`line`).map((line) => line.getAttribute(`stroke`))
    expect(strokes).toStrictEqual([`transparent`, `black`, `white`])
  })

  test(`draws a segment's arrowhead in the line's color at the end of a shorter shaft`, () => {
    const style = { color: `teal` }
    mount_line({ type: `segment`, p1: [0, 50], p2: [100, 50], arrow: `end`, style })
    const head = doc_query(`path.arrowheads`)
    expect(head.getAttribute(`fill`)).toBe(`teal`)
    expect(head.getAttribute(`d`)).toMatch(/^M750,300L/)
    expect(Number(visible_line()?.getAttribute(`x2`))).toBeLessThan(750)
  })

  test(`applies custom style`, () => {
    mount_line({
      type: `horizontal`,
      y: 50,
      style: { color: `red`, width: 2, dash: `4 2`, opacity: 0.8 },
    })
    const line = visible_line()
    expect(line?.getAttribute(`stroke`)).toBe(`red`)
    expect(line?.getAttribute(`stroke-width`)).toBe(`2`)
    expect(line?.getAttribute(`stroke-dasharray`)).toBe(`4 2`)
    expect(line?.getAttribute(`stroke-opacity`)).toBe(`0.8`)
  })

  test.each([
    [`Selected`, [0]],
    [`Selected\ntwice`, [0, 14.4]],
  ])(`renders a host-selected annotation placement of %j`, (text_content, line_offsets) => {
    const annotation = { text: text_content }
    const selected = create_reference_annotation_candidates(
      horizontal_endpoints,
      annotation,
    ).find(({ position, side }) => position === `center` && side === `below`)
    if (!selected) {
      throw new Error(`expected center-below annotation candidate`)
    }
    mount_line({ type: `horizontal`, y: 50, annotation }, { annotation_placement: selected })
    const text = doc_query(`text`)
    expect(annotation_xy()).toStrictEqual([selected.x, selected.y])
    expect(text.getAttribute(`text-anchor`)).toBe(selected.text_anchor)
    const lines = query_all(`text > tspan`)
    expect(lines.map((line) => line.textContent?.trim())).toStrictEqual(
      text_content.split(`\n`),
    )
    const offsets = lines.map((line) => Number(line.getAttribute(`y`)) - selected.y)
    offsets.forEach((offset, idx) => expect(offset).toBeCloseTo(line_offsets[idx], 6))
  })

  test.each([
    { desc: `visible is false`, ref_line: { type: `horizontal`, y: 50, visible: false } },
    { desc: `line is outside visible range`, ref_line: { type: `horizontal`, y: 150 } },
  ] as const)(`does not render when $desc`, ({ ref_line }) => {
    const target = mount_line(ref_line)
    expect(target.querySelector(`.reference-line`)).toBeNull()
  })

  test(`calls on_click, on_hover on mouseenter and on_hover(null) on mouseleave`, () => {
    const [on_click, on_hover, own_on_hover] = [vi.fn(), vi.fn(), vi.fn()]
    mount_line(
      { type: `horizontal`, y: 50, id: `test-line`, label: `Test`, on_hover: own_on_hover },
      { on_click, on_hover },
    )
    const group = doc_query(`.reference-line`)
    const expected = { line_idx: 0, line_id: `test-line`, type: `horizontal`, label: `Test` }
    group.dispatchEvent(new MouseEvent(`click`, { bubbles: true }))
    expect(on_click).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(expected))
    group.dispatchEvent(new MouseEvent(`mouseenter`, { bubbles: true }))
    expect(on_hover).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(expected))
    group.dispatchEvent(new MouseEvent(`mouseleave`, { bubbles: true }))
    expect(on_hover).toHaveBeenLastCalledWith(null)
    expect(own_on_hover.mock.calls).toStrictEqual(on_hover.mock.calls)
  })

  // the plot picks points and reports clicks on empty space itself
  test.each([
    [`reaches the plot without a click handler`, {}, 1],
    [`stays on a line with one`, { on_click: vi.fn() }, 0],
  ])(`a click %s`, (_desc, handlers, n_plot_clicks) => {
    mount_line({ type: `horizontal`, y: 50, tooltip: `n = 50`, ...handlers })
    const on_plot_click = vi.fn()
    document.body.addEventListener(`click`, on_plot_click)
    onTestFinished(() => document.body.removeEventListener(`click`, on_plot_click))
    doc_query(`.reference-line`).dispatchEvent(new MouseEvent(`click`, { bubbles: true }))
    expect(on_plot_click).toHaveBeenCalledTimes(n_plot_clicks)
  })

  test.each([
    {
      desc: `label prop`,
      ref_line: { type: `horizontal`, y: 50, label: `Important threshold` },
      expected: `Important threshold`,
    },
    {
      desc: `annotation text fallback`,
      ref_line: { type: `horizontal`, y: 50, annotation: { text: `Annotation text` } },
      expected: `Annotation text`,
    },
    {
      desc: `tooltip after the label`,
      ref_line: { type: `horizontal`, y: 50, label: `Target`, tooltip: `x<sub>0</sub>` },
      expected: `Target: x0`,
    },
    {
      desc: `1-based index fallback`,
      ref_line: { type: `horizontal`, y: 50 },
      expected: `Reference line 1`,
    },
  ] as const)(`aria-label uses $desc`, ({ ref_line, expected }) => {
    mount_line(ref_line)
    expect(doc_query(`.reference-line`).getAttribute(`aria-label`)).toBe(expected)
  })
})
