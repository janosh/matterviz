import { ELEMENT_COLOR_SCHEMES } from '#lib/colors/index.ts'
import type { CompositionType } from '#lib/composition/index.ts'
import BarChart from '#lib/composition/BarChart.svelte'
import BubbleChart from '#lib/composition/BubbleChart.svelte'
import {
  CHARGE_RISE_EM,
  composition_segments,
  fit_font_scale,
  segment_name,
  segment_suffix,
  segment_title,
} from '#lib/composition/chart.ts'
import PieChart from '#lib/composition/PieChart.svelte'
import { type Component, type ComponentProps, flushSync, mount, unmount } from 'svelte'
import { SvelteMap } from 'svelte/reactivity'
import { describe, expect, test } from 'vite-plus/test'
import { doc_query, expect_tooltip_paint } from '../setup.ts'

const lfp: CompositionType = { Li: 1, Fe: 1, P: 1, O: 4 }
const mount_chart = <T extends Component<{ composition: CompositionType }>>(
  component: T,
  props: ComponentProps<T>,
) => mount(component, { target: document.body, props })
// each chart with the selector of its per-element marks
const CHARTS = [
  [PieChart, `path.pie-segment`],
  [BarChart, `rect.bar-segment`],
  [BubbleChart, `circle.bubble`],
] as const

describe(`shared segment helpers`, () => {
  test.each(CHARTS)(
    `%o shows rich unit tooltips in the segment color and cleans up hover state`,
    async (chart, selector) => {
      const scheme = new SvelteMap([[`current`, `Vesta`]])
      const component = mount_chart(chart, {
        composition: { Fe: 2, O: 3 },
        get color_scheme() {
          return scheme.get(`current`)
        },
      } as ComponentProps<typeof chart>)
      flushSync()
      const mark = doc_query(selector)
      expect(mark.querySelector(`title`)).toBeNull()
      expect(mark.getAttribute(`aria-label`)).toBe(`Fe: 2 atoms (40%)`)
      mark.dispatchEvent(new MouseEvent(`pointerenter`, { clientX: 20, clientY: 30 }))
      flushSync()
      const tip = doc_query(`.plot-tooltip`)
      expect(tip.textContent?.trim()).toBe(`Fe: 2 atoms (40 %)`)
      expect_tooltip_paint(tip, mark.getAttribute(`fill`) ?? ``)
      expect([...tip.querySelectorAll(`small`)].map((node) => node.textContent)).toStrictEqual(
        [`atoms`, `%`],
      )
      mark.dispatchEvent(new MouseEvent(`pointermove`, { clientX: 40, clientY: 50 }))
      flushSync()
      expect(tip.style.top).toBe(`50px`)
      mark.dispatchEvent(new Event(`pointerleave`))
      flushSync()
      expect(document.querySelector(`.plot-tooltip`)).toBeNull()
      mark.dispatchEvent(new FocusEvent(`focusin`, { bubbles: true }))
      flushSync()
      expect(document.querySelector(`.plot-tooltip`)).not.toBeNull()
      document.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape` }))
      flushSync()
      expect(document.querySelector(`.plot-tooltip`)).toBeNull()
      mark.dispatchEvent(new MouseEvent(`pointerenter`))
      flushSync()
      // re-derived segments keep the open tooltip (no remount) and their new color follows
      const reopened = doc_query(`.plot-tooltip`)
      scheme.set(`current`, `Jmol`)
      flushSync()
      expect(doc_query(`.plot-tooltip`)).toBe(reopened)
      expect_tooltip_paint(reopened, ELEMENT_COLOR_SCHEMES.Jmol.Fe)
      await unmount(component)
      expect(document.querySelector(`.plot-tooltip`)).toBeNull()
    },
  )

  test(`composition_segments keeps insertion order with fractions and scheme colors`, () => {
    const segments = composition_segments({ Fe: 2, O: 3, N: 0 }, `Jmol`, {}, `p`)
    expect(segments.map((seg) => [seg.element, seg.amount, seg.fraction])).toStrictEqual([
      [`Fe`, 2, 0.4],
      [`O`, 3, 0.6],
    ])
    expect(segments[0].color).toBe(ELEMENT_COLOR_SCHEMES.Jmol.Fe)
    expect([`black`, `white`]).toContain(segments[0].text_color)
  })

  test(`composition_segments keeps species apart but colors them by element`, () => {
    const segments = composition_segments(
      { 'Fe2+': 1, 'Fe^3+': 1, 'Fe[3+]': 1, 'O2-': 4, Li: 0 },
      `Jmol`,
      { Fe: `/` },
      `p`,
    )
    expect(
      segments.map((seg) => [seg.species, seg.element, seg.charge, seg.amount]),
    ).toStrictEqual([
      [`Fe2+`, `Fe`, `2+`, 1],
      [`Fe3+`, `Fe`, `3+`, 2],
      [`O2-`, `O`, `2-`, 4],
    ])
    expect(segments.map((seg) => seg.fraction)).toStrictEqual([1 / 7, 2 / 7, 4 / 7])
    expect(segments[0].color).toBe(ELEMENT_COLOR_SCHEMES.Jmol.Fe)
    expect(segments[1].color).toBe(ELEMENT_COLOR_SCHEMES.Jmol.Fe)
    expect(segments[1].pattern).toBeDefined() // element patterns apply to every species
    expect(segments.map(segment_name)).toStrictEqual([`Fe²⁺`, `Fe³⁺`, `O²⁻`])
    expect(segment_title(segments[2])).toBe(`O²⁻: 4 atoms (57.1%)`)
    expect(() => composition_segments({ 'Fe2+3': 1 }, `Jmol`, {}, `p`)).toThrow(
      `Invalid species, element symbol or atomic number: Fe2+3`,
    )
  })

  test.each(CHARTS)(`%o labels species with superscript charges`, (chart, selector) => {
    mount_chart(chart, { composition: { 'Fe2+': 1, 'Fe3+': 2, 'O2-': 4, Li: 1 } })
    const marks = [...document.querySelectorAll(selector)]
    expect(marks.map((mark) => mark.getAttribute(`aria-label`)?.split(`:`)[0])).toStrictEqual([
      `Fe²⁺`,
      `Fe³⁺`,
      `O²⁻`,
      `Li`,
    ])
    expect(marks[0].getAttribute(`fill`)).toBe(marks[1].getAttribute(`fill`))
    // label tspans: symbol, then the charge raised as superscript (charge-free Li has none)
    const labels = [...document.querySelectorAll(`svg text`)].map((text) =>
      [...text.querySelectorAll(`tspan`)].map((tspan) => tspan.textContent?.trim()),
    )
    expect(labels.map((tspans) => tspans.slice(0, 2))).toStrictEqual([
      [`Fe`, `2+`],
      [`Fe`, `3+`],
      [`O`, `2-`],
      [`Li`, `1`],
    ])
    // tspans abut (whitespace would render as gaps); the amount drops back past the charge's
    // rise onto the uncharged subscript line
    const label = doc_query(`svg text`)
    const tspans = [...label.querySelectorAll(`tspan`)]
    expect(label.textContent).toBe(tspans.map((tspan) => tspan.textContent).join(``))
    const [, charge, amount] = tspans
    expect([charge.getAttribute(`dy`), amount.getAttribute(`dy`)]).toStrictEqual([
      `-${CHARGE_RISE_EM}em`,
      `${0.75 + CHARGE_RISE_EM}em`,
    ])
  })

  test(`composition_segments resolves per-element patterns and label contrast against the tile`, () => {
    const [iron, oxygen] = composition_segments(
      { Fe: 2, O: 3 },
      `Jmol`,
      { Fe: `/` },
      `chart-7`,
    )
    expect(oxygen.pattern).toBeUndefined()
    expect(iron.pattern?.id).toMatch(/^chart-7-pat-[0-9a-z]+$/)
    expect(iron.pattern?.bg).toBe(ELEMENT_COLOR_SCHEMES.Jmol.Fe)
    // overlay keeps the element color as the tile backdrop, so the label contrasts against it
    expect(iron.color).toBe(ELEMENT_COLOR_SCHEMES.Jmol.Fe)
    expect([`black`, `white`]).toContain(iron.text_color)
    // replace mode leaves the tile transparent -> label inherits the page text color
    const [replace] = composition_segments({ Fe: 1 }, `Jmol`, { Fe: { mode: `replace` } }, `p`)
    expect(replace.text_color).toBe(`currentColor`)
    // an explicit opaque bg is what the label actually sits on
    const [custom] = composition_segments(
      { Fe: 1 },
      `Jmol`,
      { Fe: { mode: `replace`, bg: `#000` } },
      `p`,
    )
    expect(custom.text_color).toBe(`white`)
    // a translucent custom bg has no known backdrop -> inherit rather than throw
    const [translucent] = composition_segments(
      { Fe: 1 },
      `Jmol`,
      { Fe: { bg: `rgba(0, 0, 0, 0.5)` } },
      `p`,
    )
    expect(translucent.text_color).toBe(`currentColor`)
  })

  test.each(CHARTS)(`%o fills patterned elements from its own <defs>`, (chart, selector) => {
    mount_chart(chart, {
      composition: { Fe: 2, O: 3 },
      patterns: { Fe: `x`, O: { shape: `dots`, mode: `replace` } },
    })
    const marks = [...document.querySelectorAll(selector)]
    expect(marks).toHaveLength(2)
    const ids = marks.map((mark) => {
      const match = /^url\(#(?<id>.+)\)$/.exec(mark.getAttribute(`fill`) ?? ``)
      if (!match?.groups)
        throw new Error(`fill is not a pattern url: ${mark.getAttribute(`fill`)}`)
      return match.groups.id
    })
    expect(new Set(ids).size).toBe(2)
    expect(
      [...document.querySelectorAll(`defs pattern`)].map((def) => def.id).toSorted(),
    ).toStrictEqual(ids.toSorted())
    // replace mode leaves the tile backdrop transparent
    expect(document.querySelector(`#${ids[1]} rect`)?.getAttribute(`fill`)).toBe(`transparent`)
    expect(document.querySelector(`#${ids[0]} rect`)?.getAttribute(`fill`)).not.toBe(
      `transparent`,
    )
    // ...but the hover tooltip still wears the element color rather than going see-through
    flushSync()
    marks[1].dispatchEvent(new MouseEvent(`pointerenter`))
    flushSync()
    expect_tooltip_paint(doc_query(`.plot-tooltip`), ELEMENT_COLOR_SCHEMES.Vesta.O)
  })

  const fe2o3 = { Fe: 2, O: 3 }
  test.each([
    [fe2o3, { show_amounts: true, show_percentages: false }, `2`],
    [fe2o3, { show_amounts: false, show_percentages: true }, `40%`],
    [fe2o3, { show_amounts: true, show_percentages: true }, `2=40%`],
    [fe2o3, { show_amounts: false, show_percentages: false }, ``],
    // no SI prefix or float noise for sub-1 amounts
    [{ Li: 0.1 + 0.2, O: 1 }, { show_amounts: true, show_percentages: false }, `0.3`],
  ])(`segment_suffix %j %j -> %s`, (composition, opts, expected) => {
    const [first] = composition_segments(composition, `Vesta`, {}, `p`)
    expect(segment_suffix(first, opts)).toBe(expected)
  })

  test.each([
    [{ H: 1 }, `H: 1 atom (100%)`],
    [{ H: 2, O: 1 }, `H: 2 atoms (66.7%)`],
    [{ H: 0.1 + 0.2, O: 1 }, `H: 0.3 atoms (23.1%)`], // float noise stays out of the label
    [{ Fe: 1.0000001 }, `Fe: 1 atom (100%)`], // noun matches the rounded number
  ])(`segment_title for %j`, (composition, expected) => {
    expect(segment_title(composition_segments(composition, `Vesta`, {}, `p`)[0])).toBe(
      expected,
    )
    // the hover tooltip rounds the amount (and picks the noun) the same way
    mount_chart(PieChart, { composition })
    flushSync()
    doc_query(`path.pie-segment`).dispatchEvent(new MouseEvent(`pointerenter`))
    flushSync()
    const tip_text = doc_query(`.plot-tooltip`).textContent?.trim()
    expect(tip_text).toBe(expected.replace(/%\)$/, ` %)`))
  })

  test.each([
    [1, 5, 100, 1], // fits
    [1, 4, 0, 1], // no space info -> base
    [1, 0, 100, 1], // empty label
    [1, 14, 100, 100 / 134.4], // shrink to fit: 14 chars * 0.6 * 16px = 134.4px into 100px
    [1, 40, 10, 0.7], // clamped at min factor
    [2, 10, 50, 2 * 0.7], // min factor is relative to base
  ])(`fit_font_scale(%d, %d chars, %dpx) -> %d`, (base, n_chars, space, expected) => {
    expect(fit_font_scale(base, n_chars, space)).toBeCloseTo(expected, 12)
  })

  // LiFePO4 at the default size: Bar puts the three thin segments' labels outside the bar
  test.each(
    CHARTS.flatMap(([chart]) => [[chart, true, 4] as const, [chart, false, 0] as const]),
  )(`%o show_labels=%s renders %d labels`, (chart, show_labels, expected) => {
    mount_chart(chart, { composition: lfp, show_labels })
    expect(document.querySelectorAll(`text`)).toHaveLength(expected)
  })
})

describe(`PieChart`, () => {
  // SVG path numbers in order of appearance (rounded to kill cos/sin float noise)
  const path_numbers = (path: Element) =>
    (path.getAttribute(`d`)?.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(
      (num) => Math.round(Number(num) * 1e6) / 1e6 || 0, // -0 -> 0
    )

  test(`slice arcs start at 12 o'clock and sweep clockwise by fraction`, () => {
    mount_chart(PieChart, { composition: { H: 3, O: 1 }, size: 200, stroke_width: 0 })
    const [hydrogen, oxygen] = document.querySelectorAll(`path.pie-segment`)
    // paths are centered on the origin, translated to the chart center
    expect(hydrogen.getAttribute(`transform`)).toBe(`translate(100 100)`)
    // H: 270° from the top -> large arc, ends at 9 o'clock, then in to the center:
    // M 0 -r A r r 0 1 1 -r 0 L 0 0 A 0 0 0 1 0 0 0 Z
    expect(path_numbers(hydrogen)).toStrictEqual([
      0, -100, 100, 100, 0, 1, 1, -100, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0,
    ])
    // O: 90° from 9 o'clock back to the top: no large arc
    expect(path_numbers(oxygen)).toStrictEqual([
      -100, 0, 100, 100, 0, 0, 1, 0, -100, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ])
    expect(hydrogen.getAttribute(`aria-label`)).toBe(`H: 3 atoms (75%)`)
  })

  test(`single element renders a full ring without a radial seam`, () => {
    mount_chart(PieChart, { composition: { U: 4 }, size: 200, inner_radius: 50 })
    const path = doc_query(`path.pie-segment`)
    expect(path.getAttribute(`stroke-width`)).toBe(`0`)
    // two semicircle pairs: outer radius 99.5, inner 50
    expect(new Set(path_numbers(path))).toStrictEqual(new Set([0, -99.5, 99.5, 1, -50, 50]))
  })

  test.each([
    [{ H: 1, O: 1 }, 100, 500, 39.5],
    [{ H: 1, O: 4 }, 200, 90, 89.5],
    [{ H: 1, O: 4 }, 200, 50, 50],
  ])(
    `donut %j caps its hole and keeps labels on the ring`,
    (composition, size, inner_radius, ring_inner) => {
      mount_chart(PieChart, { composition, size, inner_radius })
      expect(path_numbers(doc_query(`path.pie-segment`))).toContain(ring_inner)
      for (const label of document.querySelectorAll(`text`)) {
        const radius = Math.hypot(
          Number(label.getAttribute(`x`)) - size / 2,
          Number(label.getAttribute(`y`)) - size / 2,
        )
        expect(radius).toBeGreaterThan(ring_inner)
        expect(radius).toBeLessThan(size / 2 - 0.5)
      }
    },
  )

  test.each([
    // stainless steel: Mn, Si and C are thin slices clustered around 12 o'clock
    { Mn: 2, Cr: 18, Fe: 70, Si: 1, Ni: 8, C: 1 },
    // pushed runs that recentering would shift back into the run before them
    { Fe: 2, O: 66, Li: 86, Mn: 71, Si: 57, C: 84, Ni: 1, Cr: 26, Co: 1 },
    { Fe: 37, O: 3, Li: 3, Mn: 3, Si: 3, C: 3, Ni: 2, Cr: 3, Co: 1, Al: 2 },
  ])(
    `thin-slice labels of %j spread apart outside the rim, inside the viewBox vertically`,
    async (composition) => {
      const pie = mount_chart(PieChart, { composition, size: 200 })
      const outer_radius = Math.max(
        ...path_numbers(doc_query(`path.pie-segment`)).map(Math.abs),
      )
      expect(outer_radius).toBeLessThan(99.5) // shrunk to make room above
      const total = Object.values(composition).reduce((sum, amount) => sum + amount, 0)
      const thin_labels = Object.entries(composition)
        .filter(([, amount]) => (amount / total) * 360 < 20) // PieChart's THIN_SLICE
        .map(([element, amount]) => `${element}${amount}`)
      const outside = [...document.querySelectorAll(`text`)].filter((label) =>
        thin_labels.includes(label.textContent ?? ``),
      )
      expect(outside).toHaveLength(thin_labels.length)
      const font = 16 * 1.1 // OUTSIDE_SCALE, as the layout estimates label boxes
      const boxes = outside.map((label) => {
        const [x, y] = [`x`, `y`].map((attr) => Number(label.getAttribute(attr)))
        const half_width = ((label.textContent?.length ?? 0) * 0.6 * font) / 2
        return { x, y, half_width }
      })
      for (const { x, y } of boxes) {
        expect(y - font / 2).toBeGreaterThan(-1e-9) // clears content above the chart (top label sits flush)
        expect(y + font / 2).toBeLessThan(200 + 1e-9) // and below it
        expect(Math.hypot(x - 100, y - 100)).toBeGreaterThan(outer_radius)
      }
      for (const [idx, box] of boxes.entries()) {
        for (const other of boxes.slice(idx + 1)) {
          const apart_x = Math.abs(box.x - other.x) >= box.half_width + other.half_width
          const apart_y = Math.abs(box.y - other.y) >= font
          expect(apart_x || apart_y).toBe(true)
        }
      }
      // hidden labels take no room: the same pie without labels keeps its full radius
      await unmount(pie)
      mount_chart(PieChart, { composition, size: 200, show_labels: false })
      const hidden_pie_path = doc_query(`path.pie-segment`)
      expect(Math.max(...path_numbers(hidden_pie_path).map(Math.abs))).toBe(99.5)
    },
  )

  test(`labels are plain SVG text (exportable) with element symbol and amount subscript`, () => {
    mount_chart(PieChart, { composition: { Fe: 2, O: 3 } })
    const [fe_label] = document.querySelectorAll(`text`)
    const [symbol, amount] = fe_label.querySelectorAll(`tspan`)
    expect([symbol.textContent, amount.textContent]).toStrictEqual([`Fe`, `2`])
    // medium weights: bold symbols read as heavy blobs on small pies
    expect([symbol, amount].map((tspan) => tspan.getAttribute(`font-weight`))).toStrictEqual([
      `500`,
      `400`,
    ])
    expect(document.querySelector(`foreignObject`)).toBeNull()
    // no whitespace between the tspans (renders as a gap) and font-relative offsets, so the
    // subscript drops below the symbol at any font_scale
    expect(fe_label.textContent).toBe(`Fe2`)
    expect([amount.getAttribute(`dx`), amount.getAttribute(`dy`)]).toStrictEqual([
      `0.1em`,
      `0.75em`,
    ])
  })
})

describe(`BubbleChart`, () => {
  test(`packs non-overlapping circles with area proportional to amount`, () => {
    mount_chart(BubbleChart, { composition: { H: 4, O: 1 }, size: 200 })
    const circles = [...document.querySelectorAll(`circle`)].map((circle) => ({
      x: Number(circle.getAttribute(`cx`)),
      y: Number(circle.getAttribute(`cy`)),
      r: Number(circle.getAttribute(`r`)),
    }))
    expect(circles).toHaveLength(2)
    const [hydrogen, oxygen] = circles
    expect(hydrogen.r / oxygen.r).toBeCloseTo(2, 9) // area ratio 4:1 -> radius ratio 2:1
    const dist = Math.hypot(hydrogen.x - oxygen.x, hydrogen.y - oxygen.y)
    expect(dist).toBeCloseTo(hydrogen.r + oxygen.r, 9) // tangent, not overlapping
    for (const { x: coord_x, y: coord_y, r: radius } of circles) {
      expect(coord_x - radius).toBeGreaterThanOrEqual(-1e-9)
      expect(coord_x + radius).toBeLessThanOrEqual(200 + 1e-9)
      expect(coord_y - radius).toBeGreaterThanOrEqual(-1e-9)
      expect(coord_y + radius).toBeLessThanOrEqual(200 + 1e-9)
    }
  })

  // an empty composition, or a size/padding that leaves no drawable area, renders nothing
  test.each([
    [{}, 200, 10],
    [{ H: 4, O: 1 }, 0, 0],
    [{ H: 4, O: 1 }, 200, 100],
    [{ H: 4, O: 1 }, 200, 120],
  ])(`%j at size=%s, padding=%s renders no bubbles`, (composition, size, padding) => {
    mount_chart(BubbleChart, { composition, size, padding })
    expect(document.querySelectorAll(`circle, text`)).toHaveLength(0)
  })
})

describe(`BarChart`, () => {
  test(`segment widths are fractions of size laid end to end`, () => {
    mount_chart(BarChart, { composition: { H: 2, O: 1, C: 1 }, size: 400 })
    const rects = [...document.querySelectorAll<SVGRectElement>(`rect.bar-segment`)].map(
      (rect) => [Number(rect.getAttribute(`x`)), Number(rect.getAttribute(`width`))],
    )
    expect(rects).toStrictEqual([
      [0, 200],
      [200, 100],
      [300, 100],
    ])
    expect(doc_query(`.bar-chart`).getAttribute(`viewBox`)).toBe(`0 0 400 74`) // 20+2+30+2+20
    expect(doc_query(`clipPath rect`).getAttribute(`rx`)).toBe(`2`)
  })

  // oxfmt-ignore
  test.each([
    [`thin segments`, { H: 1, C: 1, N: 1, O: 1, Ca: 1, Mg: 1 }, [10, 64, 10, 64, 10, 64], 0],
    [`thin, inside and hidden labels`, { H: 10, C: 1, N: 0.01, O: 1, F: 0.01, Na: 1, Cl: 1 }, [10, 64, 10, 64], 1],
  ] as const)(`alternates external labels for %s`, (_label, composition, expected_y, n_inside) => {
    mount_chart(BarChart, { composition, size: 300 })
    const y_values = [...document.querySelectorAll(`text.external-label`)].map((label) =>
      Number(label.getAttribute(`y`)),
    )
    expect(y_values).toStrictEqual(expected_y) // LABEL_HEIGHT/2 and below-row center
    expect(document.querySelectorAll(`text.bar-label`)).toHaveLength(n_inside)
    // external labels keep the base size in the text color, not shrunk to their sliver in
    // its own (often pale) segment color
    for (const label of document.querySelectorAll<SVGTextElement>(`text.external-label`)) {
      expect(label.style.fill).toBe(`var(--text-color, #333)`)
      expect(label.querySelector<SVGTSpanElement>(`.element-symbol`)?.style.fontSize).toBe(
        `10px`,
      )
    }
  })

  test(`shows amount and percentage tspans when enabled`, () => {
    mount_chart(BarChart, {
      composition: { H: 2, O: 1 },
      show_percentages: true,
      show_amounts: true,
    })
    const label = doc_query(`.bar-label`)
    expect(label.textContent).toBe(`H2=66.7%`) // untrimmed: no gap before the subscript
    const amount = doc_query(`.bar-label .amount`)
    expect([amount.getAttribute(`dx`), amount.getAttribute(`dy`)]).toStrictEqual([
      `0.1em`,
      `0.75em`,
    ])
  })

  test(`forwards style, class and height and handles empty compositions`, () => {
    const attrs = { style: `background: red;`, class: `custom`, height: 50 }
    mount_chart(BarChart, { composition: {}, ...attrs })
    const svg = doc_query(`.bar-chart`)
    expect(svg.getAttribute(`style`)).toContain(`background: red;`)
    expect(svg.classList.contains(`custom`)).toBe(true)
    // the svg's height, not the viewBox's
    expect([svg.getAttribute(`height`), svg.getAttribute(`viewBox`)]).toStrictEqual([
      `50`,
      `0 0 200 74`,
    ])
    expect(document.querySelectorAll(`rect.bar-segment`)).toHaveLength(0)
  })
})
