import { symbol_map, symbol_names } from '#lib/labels'
import type { PointStyle } from '#lib/plot/core/types'
import ScatterPoint from '#lib/plot/scatter/ScatterPoint.svelte'
import { symbol, symbolCircle } from 'd3-shape'
import { flushSync, mount, tick, type ComponentProps } from 'svelte'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  doc_query,
  expect_transition_properties,
  mock_canvas_context,
  trigger_intersection,
} from '../setup'

const mount_point = (props: Partial<ComponentProps<typeof ScatterPoint>> = {}) => {
  const target = document.createElement(`div`)
  target.style.cssText = `width: 800px; height: 600px;`
  document.body.append(target)
  return mount(ScatterPoint, { target, props: { x: 100, y: 100, ...props } })
}

describe(`ScatterPoint`, () => {
  // the fill rides on a CSS variable so a parent can recolor the marker; every other paint
  // attribute falls back to a visible default when the style omits it
  test.each<{ desc: string; style?: PointStyle; attrs: Record<string, string> }>([
    {
      desc: `default style`,
      attrs: {
        fill: `var(--point-fill-color, black)`,
        'fill-opacity': `1`,
        stroke: `transparent`,
        'stroke-width': `1`,
        'stroke-opacity': `1`,
      },
    },
    {
      desc: `custom style`,
      style: {
        fill: `red`,
        radius: 5,
        stroke: `blue`,
        stroke_width: 2,
        fill_opacity: 0.5,
        stroke_opacity: 0.8,
      },
      attrs: {
        fill: `var(--point-fill-color, red)`,
        'fill-opacity': `0.5`,
        stroke: `blue`,
        'stroke-width': `2`,
        'stroke-opacity': `0.8`,
      },
    },
  ])(`renders marker paint attributes for $desc`, ({ style, attrs }) => {
    mount_point({ style })
    const path = doc_query(`path`)
    expect(path).toBeInstanceOf(SVGPathElement)
    expect(path.getAttribute(`d`)).not.toBeNull()
    for (const [attr, value] of Object.entries(attrs)) {
      expect(path.getAttribute(attr), attr).toBe(value)
    }
    expect_transition_properties(path, [
      `transform`,
      `stroke`,
      `stroke-width`,
      `stroke-opacity`,
      `fill-opacity`,
      `filter`,
      `opacity`,
    ])
    expect(getComputedStyle(path).transition).not.toMatch(/(?:^|,)\s*fill\s/)
  })

  test(`extends the transparent hit radius without changing the visible marker`, () => {
    mount_point({ style: { radius: 5 }, hit_padding: 3 })
    const hit_target = doc_query(`circle.marker-hit-target`)
    expect(hit_target.getAttribute(`r`)).toBe(`8`)
    expect(hit_target.getAttribute(`fill`)).toBe(`transparent`)
    expect(hit_target.getAttribute(`pointer-events`)).toBe(`all`)
    // without symbol_size the marker area comes from the radius: pi * r^2
    const circle_path = symbol()
      .type(symbolCircle)
      .size(Math.PI * 25)()
    expect(doc_query(`path.marker`).getAttribute(`d`)).toBe(circle_path)
  })

  test.each(symbol_names)(
    `renders the d3 %s path at the requested symbol_size`,
    (symbol_type) => {
      const style: PointStyle = { radius: 6, symbol_type, symbol_size: 100 }
      mount_point({ style })
      const shape = symbol_map[symbol_type]
      if (shape === undefined) throw new Error(`symbol_map lacks ${symbol_type}`)
      // symbol_size wins over radius (which would give pi * 36)
      expect(doc_query(`path`).getAttribute(`d`)).toBe(symbol().type(shape).size(100)())
    },
  )

  // partial configs fall back to default stroke (white) and width (0px)
  test.each([
    {
      desc: `full config`,
      hover: { enabled: true, scale: 2, stroke: `silver`, stroke_width: 3 },
      expected: { scale: `2`, stroke: `silver`, stroke_width: `3px` },
    },
    {
      desc: `partial config uses defaults`,
      hover: { enabled: true, scale: 1.5 },
      expected: { scale: `1.5`, stroke: `white`, stroke_width: `0px` },
    },
  ])(`handles hover effects with $desc`, ({ hover, expected }) => {
    mount_point({ hover, is_hovered: true })
    const group = doc_query(`g`)
    expect(doc_query(`path.marker`).classList.contains(`is-hovered`)).toBe(true)
    expect(group.style.getPropertyValue(`--hover-scale`)).toBe(expected.scale)
    expect(group.style.getPropertyValue(`--hover-stroke`)).toBe(expected.stroke)
    expect(group.style.getPropertyValue(`--hover-stroke-width`)).toBe(expected.stroke_width)
  })

  test(`applies dimmed marker state`, () => {
    mount_point({ is_dimmed: true })
    expect(doc_query(`path.marker`).classList.contains(`is-dimmed`)).toBe(true)
  })

  test(`renders point label`, () => {
    const label = {
      text: `Test Point`,
      offset: { x: 10, y: 5 },
      font_size: `12px`,
      font_family: `Arial`,
    }
    mount_point({ label })

    const text = doc_query(`text`)
    expect(text.textContent).toBe(label.text)
    expect(text.getAttribute(`x`)).toBe(String(label.offset.x))
    expect(text.getAttribute(`y`)).toBe(String(label.offset.y))
    expect(text.style.fontSize).toBe(label.font_size)
    expect(text.style.fontFamily).toBe(label.font_family)
  })

  test(`renders no text for an empty label`, () => {
    mount_point({ label: {} })
    expect(document.querySelector(`text`)).toBeNull()
  })

  test.each([`pointer`, `not-allowed`, undefined])(`cursor style %s`, (cursor) => {
    mount_point({ style: { cursor } })
    expect(doc_query(`path.marker`).style.cursor).toBe(cursor ?? ``)
  })

  // the ring is style.radius (default 4) * 2.5, and only drawn for selected points
  test.each([
    { is_selected: false, radius: undefined, expected_r: null },
    { is_selected: undefined, radius: undefined, expected_r: null },
    { is_selected: true, radius: 6, expected_r: `15` },
    { is_selected: true, radius: undefined, expected_r: `10` },
  ])(
    `effect ring for is_selected=$is_selected, radius=$radius`,
    ({ is_selected, radius, expected_r }) => {
      mount_point({ is_selected, style: { radius } })
      const ring = document.querySelector(`circle.effect-ring`)
      expect(ring?.getAttribute(`r`) ?? null).toBe(expected_r)
      // Ring must come before marker in DOM so it renders behind
      const children = [...doc_query(`g`).children]
      if (ring) {
        expect(children.indexOf(ring)).toBeLessThan(children.indexOf(doc_query(`path.marker`)))
      }
    },
  )

  // The pulse animates an SVG transform, which restyles and relayouts every frame even off
  // screen, so a ring scrolled out of view pauses and resumes when it comes back
  test.each([
    [`selected`, { is_selected: true }],
    [`highlighted`, { style: { is_highlighted: true, highlight_effect: `pulse` as const } }],
  ])(`%s effect ring pauses its pulse while off screen`, async (_desc, props) => {
    mount_point(props)
    const ring = doc_query(`circle.effect-ring`)
    await tick() // the observer's initial (visible) report
    expect(ring.classList.contains(`paused`)).toBe(false)
    trigger_intersection(ring, false)
    flushSync()
    expect(ring.classList.contains(`paused`)).toBe(true)
    trigger_intersection(ring, true)
    flushSync()
    expect(ring.classList.contains(`paused`)).toBe(false)
  })

  describe(`auto-placed labels`, () => {
    test.each([
      { desc: `auto_placement=true`, auto_placement: true, expected: `middle` },
      { desc: `auto_placement=false`, auto_placement: false, expected: null },
      { desc: `auto_placement absent`, auto_placement: undefined, expected: null },
    ])(`text-anchor is $expected when $desc`, ({ auto_placement, expected }) => {
      const label = { text: `Label`, auto_placement, offset: { x: 10, y: 0 } }
      mount_point({ label })
      expect(doc_query(`text`).getAttribute(`text-anchor`)).toBe(expected)
    })
  })

  describe(`leader lines`, () => {
    // oxfmt-ignore
    test.each([
      {
        desc: `displacement exceeds threshold`,
        offset: { x: 40, y: 30 },
        threshold: 15,
        visible: true,
      },
      {
        desc: `displacement below threshold`,
        offset: { x: 5, y: 3 },
        threshold: 15,
        visible: false,
      },
      { desc: `threshold very high`, offset: { x: 20, y: 10 }, threshold: 100, visible: false },
      {
        desc: `rendered line too short after edge subtraction`,
        offset: { x: 16, y: 0 },
        threshold: 10,
        visible: false,
      },
    ])(`$desc → visible=$visible`, ({ offset, threshold, visible }) => {
      // auto-placed "Pt" at 10px (no canvas: 6 px per character) sits beside its marker at a 16 px
      // offset: its padded 22 px box leaves a ~1 px line, under the 6 px minimum → suppressed
      const label = { text: `Pt`, offset, auto_placement: true }
      mount_point({ label, leader_line_threshold: threshold })
      const line = document.querySelector(`line.leader-line`)
      if (visible) expect(line).toBeInstanceOf(SVGLineElement)
      else expect(line).toBeNull()
    })

    // A leader runs from the marker's edge to 1 px short of the letters' ink, not the padded
    // placement box: the baseline sits half an x-height (2.5 px) below the label centre, caps
    // reach 7 px above it, descenders 2 px below, characters are 6 px wide. Manual text starts
    // at its offset (LongLabel at -80 spans -80 to -26). A symbol_size marker's edge is the
    // radius of a circle of its area.
    test.each([
      { desc: `caps below`, text: `MACE`, offset: [0, 40], line: [0, 3, 0, 34.5] },
      { desc: `descenders above`, text: `pg`, offset: [0, -40], line: [0, -3, 0, -34.5] },
      { desc: `text right`, text: `LongLabel`, offset: [60, 0], line: [3, 0, 32, 0] },
      // two lines 12 px apart: the first line's caps top the block, the last line's baseline
      // bottoms it, 6 px either side of the single-line baseline
      { desc: `two lines below`, text: `MACE\nMACE`, offset: [0, 40], line: [0, 3, 0, 28.5] },
      {
        desc: `manual text left`,
        text: `LongLabel`,
        offset: [-80, 0],
        label: { auto_placement: false },
        line: [-3, 0, -25, 0],
      },
      // 2em of an inherited 20 px: lines 48 px apart, 24 px either side of the baseline
      {
        desc: `two em-sized lines below`,
        text: `MACE\nMACE`,
        offset: [0, 80],
        label: { font_size: `2em` },
        line: [0, 3, 0, 50.5],
      },
      {
        desc: `caps below a symbol_size marker`,
        text: `MACE`,
        offset: [0, 60],
        style: { symbol_type: `Square`, symbol_size: 400 } as const,
        line: [0, Math.sqrt(400 / Math.PI), 0, 54.5],
      },
    ])(`leader line ends at the ink of $desc`, (test_case) => {
      const { text, label, style } = test_case
      const [offset_x, offset_y] = test_case.offset
      onTestFinished(() => void vi.restoreAllMocks())
      mock_canvas_context({
        measureText: (line: string) => ({
          width: line.length * 6,
          fontBoundingBoxAscent: 9,
          fontBoundingBoxDescent: 3,
          actualBoundingBoxAscent: /^[a-z]+$/.test(line) ? 5 : 7,
          actualBoundingBoxDescent: /[gjpqy]/.test(line) ? 2 : 0,
        }),
      })
      mount_point({
        label: { text, offset: { x: offset_x, y: offset_y }, auto_placement: true, ...label },
        leader_line_threshold: 10,
        inherited_font_size: 20,
        style: { radius: 3, ...style },
      })
      const line = doc_query(`line.leader-line`)
      const coords = [`x1`, `y1`, `x2`, `y2`].map((attr) => Number(line.getAttribute(attr)))
      expect(coords).toEqual(test_case.line)
    })
  })

  // multi-line labels draw as stacked tspans centred on the label position, the block
  // placement sized (estimate_label_size budgets 1.2 em per line). Each line sits at its own
  // offset: an empty line has no character to carry a relative dy, which collapsed C onto A's
  test(`multi-line labels stack around their centre`, () => {
    mount_point({ label: { text: `A\n\nC`, offset: { x: 30, y: 4 }, auto_placement: true } })
    const tspans = [...document.querySelectorAll(`text.label-text tspan`)].map((el) =>
      [`x`, `y`, `dy`].map((attr) => el.getAttribute(attr)).join(` `),
    )
    expect(tspans).toEqual([`30 4 -1.2em`, `30 4 0em`, `30 4 1.2em`])
  })

  test.each([
    [
      `coordinates plus offset`,
      { x: 100, y: 150, offset: { x: 10, y: -10 } },
      `translate(110 140)`,
    ],
    [
      `negative coordinates plus offset`,
      { x: -100, y: -150, offset: { x: -10, y: 10 } },
      `translate(-110 -140)`,
    ],
    [
      `custom tween duration`,
      { x: 100, y: 150, point_tween: { duration: 800 } },
      `translate(100 150)`,
    ],
  ] as const)(`renders at %s without animating on mount`, (_name, props, expected) => {
    mount_point(props)
    expect(doc_query(`g`).getAttribute(`transform`)).toBe(expected)
  })
})
