import ColorBar from '#lib/plot/core/components/ColorBar.svelte'
import ColorBarDecoration from '#lib/plot/core/components/ColorBarDecoration.svelte'
import * as text_metrics from '#lib/plot/core/text-metrics.ts'
import { create_colorbar_decoration } from '#lib/plot/core/placed-decoration.svelte.ts'
import type { PlacedDecoration } from '#lib/plot/core/placed-decoration.svelte.ts'
import type { Vec2 } from '#lib/math.ts'
import { type D3InterpolateName, get_d3_interpolator } from '#lib/colors/index.ts'
import type { AxisOption, ColorScaleOption, ScaleType } from '#lib/plot/core/types.ts'
import { resolve_color_scale } from '#lib/plot/core/scales.ts'
import * as d3_sc from 'd3-scale-chromatic'
import { flushSync, mount, tick, unmount } from 'svelte'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  bind_props,
  doc_query,
  mount_in_test,
  query,
  trigger_resize_observer,
} from '../setup.ts'

const mount_bar = (props: Record<string, unknown>) => {
  const component = mount(ColorBar, { target: document.body, props })
  onTestFinished(() => unmount(component))
}
const tick_spans = () => [
  ...document.querySelectorAll<HTMLElement>(`.colorbar > div.bar > span.tick-label`),
]
const tick_texts = () => tick_spans().map((span) => span.textContent)
const select_option = async (trigger: HTMLButtonElement, label: string) => {
  trigger.click()
  await tick()
  const option = [...document.querySelectorAll<HTMLButtonElement>(`[role="option"]`)].find(
    (node) => node.textContent?.includes(label),
  )
  if (!option) throw new Error(`Missing ${label} option`)
  option.click()
  await tick()
}

describe(`ColorBar layout`, () => {
  test.each([false, true])(
    `marks clipped endpoints even between nice ticks (reversed=%s)`,
    async (reversed) => {
      const value_range = reversed ? [0.97, 0.83] : [0.83, 0.97]
      mount_bar({ color_scale: { value_range }, data_range: [0, 1], tick_format: `.0%` })
      await tick()
      const labels = tick_texts()
      expect([labels[0], labels.at(-1)]).toStrictEqual(
        reversed ? [`≥97%`, `≤83%`] : [`≤83%`, `≥97%`],
      )
    },
  )

  test(`forwards title/bar/wrapper styles and positions horizontal ticks`, () => {
    mount_bar({
      title: `Test Horizontal`,
      color_scale: { scheme: `interpolateViridis`, value_range: [0, 100] },
      tick_labels: 5, // D3 nice().ticks(5) for [0, 100] -> [0, 20, 40, 60, 80, 100]
      title_side: `left`,
      tick_side: `primary`, // primary = bottom for horizontal
      bar_style: `width: 200px; height: 20px;`,
      title_style: `font-weight: bold;`,
      wrapper_style: `margin: 10px;`,
      backdrop: `rgb(10, 20, 30)`,
    })
    const title_row = doc_query(`.colorbar .title-row`)
    expect(doc_query(`.colorbar .label`).textContent).toBe(`Test Horizontal`)
    expect(title_row.getAttribute(`style`)).toContain(`font-weight: bold;`)
    expect(title_row.classList.contains(`left`)).toBe(true)
    const bar = doc_query(`.colorbar > div.bar`)
    expect([bar.style.width, bar.style.height]).toStrictEqual([`200px`, `20px`])
    expect(bar.classList.contains(`horizontal`)).toBe(true)
    const wrapper = doc_query(`.colorbar`)
    expect(wrapper.style.margin).toBe(`10px`)
    expect(wrapper.style.flexDirection).toBe(`row`) // title_side: left
    expect(tick_texts()).toStrictEqual([`0`, `20`, `40`, `60`, `80`, `100`])
    expect(tick_spans().map((span) => span.style.left)).toStrictEqual(
      [0, 20, 40, 60, 80, 100].map((pct) => `${pct}%`),
    )
    expect(tick_spans()[0].classList).toContain(`horizontal`)
    expect(tick_spans()[0].classList).toContain(`tick-primary`)
    // title and tick labels sit on the plot without a box unless --cbar-*-bg sets one
    flushSync() // injected component CSS lands in document.head from an effect
    const css = document.head.innerHTML.replaceAll(/\s+/g, ` `)
    expect(css).toContain(`background: var(--cbar-label-bg);`)
    expect(css).toContain(`background: var(--cbar-tick-label-bg);`)
    expect(css).toContain(`font-weight: var(--cbar-tick-label-font-weight, 400);`)
    expect(css).not.toContain(`backdrop-filter`)
  })

  test(`vertical bars run bottom-up and size from the thickness variable`, () => {
    mount_bar({
      title: `Vertical`,
      orientation: `vertical`,
      color_scale: { value_range: [-50, 50] },
      tick_labels: 4, // D3 nice().ticks(4) for [-50, 50] -> [-60, -40, -20, 0, 20, 40, 60]
      tick_side: `secondary`, // secondary = left for vertical
    })
    const bar = doc_query(`.colorbar > div.bar`)
    expect(globalThis.getComputedStyle(bar).width).toBe(`10px`) // --cbar-thickness
    expect(globalThis.getComputedStyle(bar).height).not.toBe(`10px`)
    expect(tick_texts()).toStrictEqual([`−60`, `−40`, `−20`, `0`, `20`, `40`, `60`])
    // the low end sits at the bottom (top: 100%), the high end at the top
    tick_spans().forEach((span, idx) =>
      expect(Number(span.style.top.replace(`%`, ``))).toBeCloseTo(100 - (100 * idx) / 6, 6),
    )
    expect(tick_spans()[0].classList).toContain(`vertical`)
    expect(tick_spans()[0].classList).toContain(`tick-secondary`)
  })

  test(`rejects invalid scales`, () => {
    // only canonical `interpolate*` names resolve; the cast exercises the runtime guard
    const color_scale = `Viridis` as D3InterpolateName
    expect(() => mount_bar({ color_scale })).toThrow(`Unknown D3 color interpolator: Viridis`)
  })

  test.each([{ range: [1e308, 1.1e308] }, { range: [Number.MIN_VALUE, 1e-300] }])(
    `rejects unrepresentable log tick domains for $range`,
    ({ range }) => {
      const color_scale = { value_range: range, type: `log` }
      expect(() => mount_bar({ color_scale })).toThrow(/log.*range/i)
    },
  )

  // Labels are absolutely positioned, so without a gutter they overflow into neighbors.
  test.each([
    [{}, `tick-primary`],
    [{ tick_side: `secondary` as const }, `tick-secondary`],
    [{ tick_labels: 0 }, undefined],
    [{ tick_side: `inside` as const }, undefined],
  ])(`outside ticks mark a bar gutter class %j`, (props, gutter_class) => {
    mount_bar({ tick_labels: 2, ...props })
    const bar = doc_query(`.colorbar > div.bar`)
    expect(bar.classList.contains(`tick-primary`)).toBe(gutter_class === `tick-primary`)
    expect(bar.classList.contains(`tick-secondary`)).toBe(gutter_class === `tick-secondary`)
  })

  // The title row defaults to the side opposite the ticks; inside ticks leave it on the
  // row axis. An explicit title_side wins and lands as a class on the title row.
  test.each([
    [`horizontal`, `primary`, undefined, `column`, null],
    [`horizontal`, `secondary`, undefined, `column-reverse`, null],
    [`vertical`, `primary`, undefined, `row`, null],
    [`vertical`, `secondary`, undefined, `row-reverse`, null],
    [`horizontal`, `inside`, undefined, `row`, null],
    [`vertical`, `inside`, undefined, `row`, null],
    [`horizontal`, `primary`, `top`, `column`, null],
    [`horizontal`, `primary`, `bottom`, `column-reverse`, `top`],
    [`horizontal`, `secondary`, `top`, `column`, `bottom`],
    [`vertical`, `primary`, `right`, `row-reverse`, `left`],
    [`vertical`, `secondary`, `left`, `row`, `right`],
  ] as const)(
    `orientation=%s tick_side=%s title_side=%s -> flex-direction %s`,
    (orientation, tick_side, title_side, flex_dir, margin_side) => {
      mount_bar({ title: `Title`, orientation, tick_side, title_side })
      expect(doc_query(`.colorbar`).style.flexDirection).toBe(flex_dir)
      expect(doc_query(`.colorbar .label`).textContent).toBe(`Title`)
      const title_row = doc_query(`.colorbar .title-row`)
      if (margin_side) {
        expect(title_row.style.getPropertyValue(`margin-${margin_side}`)).toBe(
          `var(--cbar-label-overlap-offset, 1em)`,
        )
      } else expect(title_row.style.cssText).not.toContain(`margin-`)
      if (title_side) {
        expect(title_row.classList.contains(title_side)).toBe(true)
      }
    },
  )
})

describe(`ColorBar tick_side='inside'`, () => {
  // the outermost ticks would sit on the bar ends, so they are dropped and the rest keep
  // their fractional positions; label colour contrasts with the bar colour underneath
  test.each([
    [
      `horizontal`,
      [0, 100],
      `left`,
      [
        [`20`, `20%`, `white`],
        [`40`, `40%`, `white`],
        [`60`, `60%`, `black`], // viridis(0.6) teal: white only 3.0:1, black 7.0:1
        [`80`, `80%`, `black`],
      ],
    ],
    [
      `vertical`,
      [10, 90],
      `top`,
      [
        [`20`, `87.5%`, `white`],
        [`30`, `75%`, `white`],
        [`40`, `62.5%`, `white`],
        [`50`, `50%`, `black`], // viridis' mid-tone teals: black beats white's < 4.5:1
        [`60`, `37.5%`, `black`],
        [`70`, `25%`, `black`],
        [`80`, `12.5%`, `black`],
      ],
    ],
  ] as const)(
    `%s hides the end ticks and centres the rest`,
    (orientation, range, prop, rows) => {
      mount_bar({
        orientation,
        tick_side: `inside`,
        color_scale: { scheme: `interpolateViridis`, value_range: [...range] },
        tick_labels: 6,
      })
      expect(
        tick_spans().map((span) => [span.textContent, span.style[prop], span.style.color]),
      ).toStrictEqual(rows)
      expect(tick_spans()[0].classList).toContain(orientation)
      expect(tick_spans()[0].classList).toContain(`tick-inside`)
    },
  )

  test.each([
    [`transparent`, `transparent`, `white`],
    [`translucent`, `rgba(255, 255, 255, 0.1)`, `white`],
    [`unresolved`, `var(--missing-scale-color)`, `inherit`],
  ])(`handles %s custom scale colors for inside ticks`, async (_desc, color, expected) => {
    const color_scale = { scheme: () => color }
    mount_bar({ tick_side: `inside`, color_scale, style: `--page-bg: black` })
    await tick()
    expect(doc_query(`.tick-label`).style.color).toBe(expected)
  })
})

describe(`ColorBar tick labels`, () => {
  test(`updates the formatter when switching between numeric, date, and default labels`, async () => {
    const state = $state<{ tick_format?: string }>({ tick_format: undefined })
    mount_bar(bind_props({ tick_labels: 3, snap_ticks: false }, state))
    const label_widths: number[] = []
    const epoch_year = String(new Date(0).getFullYear())
    for (const [spec, expected] of [
      [undefined, [`0`, `0.5`, `1`]],
      [`.1f`, [`0.0`, `0.5`, `1.0`]],
      [`%Y`, [epoch_year]],
      [`.0%`, [`0%`, `50%`, `100%`]],
      [undefined, [`0`, `0.5`, `1`]],
    ] as const) {
      state.tick_format = spec
      await tick()
      expect(tick_texts()).toStrictEqual(expected)
      label_widths.push(
        Number(
          doc_query(`.colorbar`)
            .style.getPropertyValue(`--cbar-tick-label-width`)
            .replace(`px`, ``),
        ),
      )
    }
    expect(label_widths[2]).toBeGreaterThan(label_widths[0])
    expect(label_widths.at(-1)).toBe(label_widths[0])
  })

  // vertical labels stack by line height along the bar's height, bottom-up
  // oxfmt-ignore
  const bar_cases = [[`horizontal`, false], [`horizontal`, true], [`vertical`, false], [`vertical`, true]] as const
  test.each(bar_cases)(
    `%s bar keeps fitting decimal ticks after resizing (reversed=%s)`,
    async (orientation, reversed) => {
      const value_range = reversed ? [3.5, 0] : [0, 3.5]
      mount_bar({ color_scale: { value_range }, tick_labels: 5, orientation })
      const client_size = orientation === `vertical` ? `clientHeight` : `clientWidth`
      const bar = doc_query(`.colorbar .bar`)
      // happy-dom doesn't resolve the padding shorthand's CSS variable into longhands.
      for (const label of tick_spans()) {
        label.style.paddingLeft = `2px`
        label.style.paddingRight = `2px`
      }
      const expected = [`0`, `0.5`, `1`, `1.5`, `2`, `2.5`, `3`, `3.5`]
      if (reversed) expected.reverse()
      // 8 stacked 9 px lines (2 px apart) fit in 80 px, where labels side by side would not
      const roomy = orientation === `vertical` ? 80 : 167
      for (const width of [roomy, 70, roomy]) {
        Object.defineProperty(bar, client_size, { value: width, configurable: true })
        trigger_resize_observer(bar)
        await tick()
        if (width === roomy) expect(tick_texts()).toStrictEqual(expected)
        else {
          expect(tick_texts().length).toBeLessThan(expected.length)
          expect(tick_texts()[0]).toBe(expected[0])
          expect(tick_texts().at(-1)).toBe(expected.at(-1))
        }
      }
      // a resize leaving the labels' font alone re-thins the ticks without re-measuring them
      const measure = vi.spyOn(text_metrics, `measure_text_line`)
      trigger_resize_observer(bar)
      await tick()
      expect(measure).not.toHaveBeenCalled()
    },
  )

  const day = (month: number, date: number, hours = 0, minutes = 0, seconds = 0) =>
    new Date(2024, month, date, hours, minutes, seconds).getTime()
  // oxfmt-ignore
  test.each<[Record<string, unknown>, string[]]>([
    [
      { range: [day(0, 1), day(11, 31)], tick_format: `%Y-%m-%d`, tick_labels: 3 },
      [`2024-01-01`, `2024-07-01`, `2024-12-31`],
    ],
    [
      { range: [0, 10], tick_format: `.1r`, tick_labels: 6, snap_ticks: true },
      [`0`, `2`, `4`, `6`, `8`, `10`],
    ],
    [{ range: [0, 1], tick_format: `.0%`, tick_labels: 5 }, [`0%`, `25%`, `50%`, `75%`, `100%`]],
    // explicit scientific formats share format_num's compact exponents with the axes
    [{ range: [1e5, 1e6], tick_format: `.0e`, tick_labels: [1e5, 1e6] }, [`1e5`, `1e6`]],
    [{ range: [0.1234, 5.6789], tick_labels: 3 }, [`0.123`, `2.9`, `5.68`]],
    [{ range: [1000, 5000], tick_labels: 2 }, [`1k`, `5k`]],
    // Adaptive precision distinguishes values that would otherwise all display as 1k.
    [{ range: [1000, 1002], tick_labels: 3 }, [`1000`, `1001`, `1002`]],
    [{ range: [0, 99], tick_labels: 4 }, [`0`, `33`, `66`, `99`]],
    [
      // Explicit arrays ignore snap_ticks and discard duplicate values/non-numbers.
      {
        range: [0, 100],
        tick_labels: [10, 25, `50`, 50, `n/a`, 75, 90],
        snap_ticks: true,
      },
      [`10`, `25`, `50`, `75`, `90`],
    ],
    [
      // Rounding must not put a zero tick outside a positive log domain.
      { range: [0.1, 10], scale_type: `log`, tick_format: `d`, snap_ticks: true },
      [`1`, `10`],
    ],
    [
      {
        range: [0, 2],
        tick_labels: 9,
        tick_format: `d`,
        orientation: `vertical`,
        tick_side: `inside`,
      },
      [`1`],
    ],
    [
      // Equal labels can also come from nonadjacent explicit tick values.
      { range: [0, 2], tick_labels: [0.1, 0.2, 1, 1.1, 0.3, 2], tick_format: `d` },
      [`0`, `1`, `2`],
    ],
    [{ range: [0, 0.1], tick_labels: 5, tick_format: `.1f` }, [`0.0`, `0.1`]],
    // no integer fits: an integer format falls back to decimal ticks and labels
    [{ range: [0.2, 0.8], tick_labels: 4, tick_format: `d` }, [`0.2`, `0.4`, `0.6`, `0.8`]],
  ])(`renders labels for %j`, ({ range, scale_type, ...props }, expected) => {
    const color_scale = { value_range: range, type: scale_type }
    mount_bar({ snap_ticks: false, ...props, color_scale })
    expect(tick_texts()).toStrictEqual(expected)
  })

  // `.0f` prints integers too, so its ticks must sit at the rounded values like `d`'s
  test.each([
    [false, `d`],
    [true, `d`],
    [false, `,.0f`],
  ])(
    `positions rounded arcsinh ticks at their labeled values (reversed=%s, format %s)`,
    (reversed, tick_format) => {
      mount_bar({
        color_scale: {
          value_range: reversed ? [38, 0] : [0, 38],
          type: { type: `arcsinh`, threshold: 0.25 },
        },
        tick_format,
        tick_labels: 4,
      })
      expect(tick_texts()).toStrictEqual(reversed ? [`10`, `1`, `0`] : [`0`, `1`, `10`])
      for (const span of tick_spans()) {
        const value = Number(span.textContent)
        const percent = (100 * Math.asinh(value / 0.25)) / Math.asinh(38 / 0.25)
        const actual_percent = Number(span.style.left.replace(`%`, ``))
        const expected_percent = reversed ? 100 - percent : percent
        // CSS serializes double-precision percentages; 1e-10 percentage points is ample.
        expect(Math.abs(actual_percent - expected_percent)).toBeLessThan(1e-10)
      }
    },
  )

  // five decades thin to every other one for the 3 labels asked for
  test.each<{ range: Vec2; values: number[]; labels: string[] }>([
    { range: [1, 27946], values: [1, 100, 10000], labels: [`1`, `100`, `10k`] },
    { range: [27946, 1], values: [10000, 100, 1], labels: [`10k`, `100`, `1`] },
    // d3's six sub-decade ticks overshoot the 3 asked for, so every other one is kept
    { range: [2.3, 8.7], values: [3, 5, 7], labels: [`3`, `5`, `7`] },
    { range: [1e-12, 3e-8], values: [1e-12, 1e-10, 1e-8], labels: [`1e-12`, `1e-10`, `1e-8`] },
  ])(
    `uses readable log ticks within an unexpanded $range`,
    async ({ range, values, labels }) => {
      const state = $state({ nice_range: [0, 1] as Vec2 })
      const color_scale = { value_range: range, type: `log` }
      mount_bar(bind_props({ color_scale, tick_labels: 3, snap_ticks: false }, state))
      await tick()
      expect(state.nice_range).toStrictEqual(range)
      expect(tick_texts()).toStrictEqual(labels)
      tick_spans().forEach((span, idx) => {
        const position =
          (100 * Math.log(values[idx] / range[0])) / Math.log(range[1] / range[0])
        // CSS percentages should agree to 1e-10 percentage points.
        const actual_position = Number(span.style.left.replace(`%`, ``))
        expect(Math.abs(actual_position - position)).toBeLessThan(1e-10)
      })
    },
  )

  test(`formats intra-day ticks with a time format`, () => {
    mount_bar({
      color_scale: { value_range: [day(0, 1), day(0, 1, 23, 59, 59)] },
      tick_format: `%H:%M`,
      tick_labels: 5,
      snap_ticks: false,
    })
    const texts = tick_texts()
    expect(texts).toHaveLength(5)
    expect(texts[0]).toBe(`00:00`)
    expect([`11:59`, `12:00`]).toContain(texts[2])
    expect(texts[4]).toBe(`23:59`)
  })

  test.each<[ScaleType, Vec2, string[]]>([
    [`log`, [1, 1000], [`1`, `10`, `100`, `1k`]],
    // nice() widens the log domain to whole decades: [0.05, 3] -> [0.01, 10]
    [`log`, [0.05, 3], [`0.01`, `0.1`, `1`, `10`]],
    [`linear`, [100, 0], [`100`, `80`, `60`, `40`, `20`, `0`]],
    // positive bounds below the LOG_EPS axis floor (1e-9) keep their full span
    [`log`, [1e-12, 1e-6], [`1e-12`, `1e-10`, `1e-8`, `1e-6`]],
    // 17 decades keep every 4th for the 4 labels asked for, not one label per decade
    [`log`, [1e-8, 1e8], [`1e-8`, `1e-4`, `1`, `10k`, `100M`]],
    // a descending log range runs high-to-low instead of collapsing to one point
    [`log`, [1000, 1], [`1k`, `100`, `10`, `1`]],
  ])(`%s ticks for range %j`, (scale_type, range, ticks) => {
    mount_bar({ color_scale: { value_range: range, type: scale_type }, tick_labels: 4 })
    expect(tick_texts()).toStrictEqual(ticks)
    tick_spans().forEach((span, idx) =>
      expect(Number(span.style.left.replace(`%`, ``))).toBeCloseTo(
        (100 * idx) / (ticks.length - 1),
        6,
      ),
    )
  })

  test.each([`log`, `arcsinh`] as const)(
    `descending %s ticks stay in visual order after measurement and inside the bar`,
    async (scale_type) => {
      const state = $state<{ tick_side: `primary` | `inside` }>({ tick_side: `primary` })
      const color_scale = { value_range: [1000, 1], type: scale_type }
      mount_bar(bind_props({ color_scale, tick_labels: 4 }, state))
      await tick()
      expect(tick_texts()).toStrictEqual([`1k`, `100`, `10`, `1`])
      state.tick_side = `inside`
      await tick()
      expect(tick_texts()).toStrictEqual([`100`, `10`])
    },
  )
})

describe(`ColorBar gradient`, () => {
  // Niced ends past value_range take the end colors: a cyclic or clipped palette must not
  // wrap around or run past its ends in the extension
  test.each([
    { range: [1, 9], expected: [0, 5, 10] },
    { range: [9, 1], expected: [10, 5, 0] },
  ] satisfies { range: Vec2; expected: number[] }[])(
    `samples the color scale over the displayed domain despite palette options for $range`,
    ({ range, expected }) => {
      const scheme = (frac: number) => `rgb(${Math.round(255 * frac)}, 0, 0)`
      mount_bar({
        color_scale: { scheme, value_range: range },
        tick_labels: 4,
        steps: 3,
        color_scale_options,
        selected_color_scale_key: `plasma`,
      })
      const labels = tick_texts()
      expect([labels[0], labels.at(-1)]).toStrictEqual(
        [expected[0], expected.at(-1)].map(String),
      )
      expect(doc_query(`.colorbar .bar`).getAttribute(`style`)).toContain(
        [0, 0.5, 1].map(scheme).join(`, `),
      )
    },
  )

  test(`log gradient spans positive bounds below LOG_EPS`, () => {
    const color_scale = { value_range: [1e-12, 1e-6], type: `log` }
    mount_bar({ color_scale, steps: 3, tick_labels: 4 })
    const gradient = doc_query(`.colorbar .bar`).getAttribute(`style`) ?? ``
    // with the floor clamped at 1e-9 the midpoint 1e-9 would render the bottom color
    expect(gradient.match(/#[0-9a-f]{6}/g)).toStrictEqual(
      [0, 0.5, 1].map(d3_sc.interpolateViridis),
    )
  })

  // value_range[0] takes the palette start (as in every color-mapped component), so a
  // descending range keeps the gradient and flips the ticks; reversing the palette too keeps
  // each value's color and flips the gradient instead
  test.each([
    [undefined, 0, 1],
    [[1, 0], 1, 0],
  ] as const)(
    `descending range with palette_range %j reports the niced range`,
    async (palette_range, left_frac, right_frac) => {
      const state = $state({ nice_range: [0, 1] as Vec2 })
      const color_scale = { value_range: [99, 0], palette_range }
      mount_bar(bind_props({ color_scale, tick_labels: 4, steps: 3 }, state))
      await tick()
      expect(state.nice_range).toStrictEqual([100, 0])
      expect(tick_texts()[0]).toBe(`100`)
      const gradient = doc_query(`.colorbar .bar`).getAttribute(`style`) ?? ``
      const [first, , last] = gradient.match(/#[0-9a-f]{6}/g) ?? []
      expect([first, last]).toStrictEqual(
        [left_frac, right_frac].map(d3_sc.interpolateViridis),
      )
    },
  )

  // the bar spans the color scale's range (so it matches the colored data) with nice ticks
  // inside, for diverging scales by default (±549 would nice to ±1000 at 3 ticks, painting
  // 45% of the bar in flat end colors) and wherever extend_range is false
  const red = (frac: number) => `rgb(${Math.round(255 * frac)}, 0, 0)`
  test.each<[string, Record<string, unknown>, Vec2, string[]]>([
    [
      `symmetric`,
      { value_range: [-549, 549], symmetric: true },
      [-549, 549],
      [`−500`, `0`, `500`],
    ],
    [`midpoint`, { value_range: [-549, 549], midpoint: 0 }, [-549, 549], [`−500`, `0`, `500`]],
    [
      `extend_range false`,
      { value_range: [14, 3823], extend_range: false },
      [14, 3823],
      [`1k`, `2k`, `3k`],
    ],
    // fewer nice ticks than asked fit inside ([2000], [100, 200]), so a finer count fills in
    [
      `extend_range false, sparse`,
      { value_range: [1, 294], extend_range: false },
      [1, 294],
      [`50`, `100`, `150`, `200`, `250`],
    ],
    [
      `extend_range false, 2 ticks`,
      { value_range: [14, 3823], extend_range: false, tick_labels: 2 },
      [14, 3823],
      [`1k`, `2k`, `3k`],
    ],
    [
      `sequential default`,
      { value_range: [14, 3823] },
      [0, 4000],
      [`0`, `1k`, `2k`, `3k`, `4k`],
    ],
    [
      `diverging, extend_range true`,
      { value_range: [-549, 549], symmetric: true, extend_range: true },
      [-1000, 1000],
      [`−1k`, `−500`, `0`, `500`, `1k`],
    ],
  ])(
    `%s: bar range and ticks`,
    async (_name, { extend_range, tick_labels = 3, ...scale }, domain, labels) => {
      const state = $state({ nice_range: [0, 1] as Vec2 })
      const color_scale = { scheme: red, ...scale }
      mount_bar(bind_props({ color_scale, extend_range, tick_labels, steps: 3 }, state))
      await tick()
      expect(state.nice_range).toStrictEqual(domain)
      expect(tick_texts()).toStrictEqual(labels)
      const [lo, hi] = domain
      for (const span of tick_spans()) {
        const value = Number(span.textContent?.replace(`−`, `-`).replace(`k`, `e3`))
        expect(value).toBeGreaterThanOrEqual(lo)
        expect(value).toBeLessThanOrEqual(hi)
        // CSS percentages should agree to 1e-10 percentage points.
        const percent = Number(span.style.left.replace(`%`, ``))
        expect(Math.abs(percent - (100 * (value - lo)) / (hi - lo))).toBeLessThan(1e-10)
      }
      // gradient stops at the bar's ends and middle sample the scale over the shown domain:
      // unwidened, the ends are the palette ends and the middle its center
      const { color_fn } = resolve_color_scale(color_scale, [0, 1])
      const gradient = doc_query(`.colorbar .bar`).getAttribute(`style`) ?? ``
      expect(gradient).toContain([lo, (lo + hi) / 2, hi].map(color_fn).join(`, `))
    },
  )

  test(`samples a custom interpolator once per step across [0, 1]`, () => {
    const custom_scale = vi.fn((frac: number): string => `rgb(${frac * 255}, 0, 0)`)
    mount_bar({
      color_scale: { scheme: custom_scale },
      color_scale_options: [{ key: `custom`, label: `Custom` }],
      selected_color_scale_key: `custom`,
    }) // default steps=50
    expect(custom_scale).toHaveBeenCalledTimes(50)
    expect(custom_scale).toHaveBeenNthCalledWith(1, expect.closeTo(0))
    expect(custom_scale).toHaveBeenNthCalledWith(50, expect.closeTo(1))
    expect(doc_query(`.bar`).getAttribute(`style`)).toContain(`rgb(255, 0, 0)`)
    expect(doc_query(`.color-scale-select`).textContent).toContain(`Custom`)
  })
})

// Test data for interactive features
const property_options: AxisOption[] = [
  { key: `energy`, label: `Energy`, unit: `eV` },
  { key: `volume`, label: `Volume`, unit: `Å³` },
  { key: `pressure`, label: `Pressure`, unit: `GPa` },
]

const color_scale_options: ColorScaleOption[] = [
  { key: `viridis`, label: `Viridis` },
  { key: `plasma`, label: `Plasma` },
  { key: `inferno`, label: `Inferno` },
]

describe(`ColorBar Interactive Selects`, () => {
  test.each([
    [{ property_options, selected_property_key: `energy` }, `Energy (eV)`, undefined],
    [{ property_options }, `Static`, undefined],
    [{ property_options, selected_property_key: `missing` }, `Static`, undefined],
    [{ color_scale_options, selected_color_scale_key: `viridis` }, undefined, `Viridis`],
    [{ color_scale_options }, undefined, `Select…`],
    [{ color_scale_options, selected_color_scale_key: `missing` }, undefined, `Select…`],
    [{}, undefined, undefined],
  ] as const)(
    `renders controls and static title for %j`,
    (props, property_label, scale_label) => {
      const color_scale = { value_range: [0, 10] as [number, number] }
      mount_bar({ ...props, title: `Static`, color_scale, orientation: `vertical` })
      // only a rotated title is narrow, the selects are upright
      const { maxWidth } = doc_query(`.title-row`).style
      expect(maxWidth === ``).toBe(Boolean(property_label ?? scale_label))
      for (const [selector, expected] of [
        [`button.property-select`, property_label],
        [`button.color-scale-select`, scale_label],
      ] as const) {
        const trigger = document.querySelector(selector)
        // Exact label after the arrow: no internal interpolator name leaks into the UI.
        if (expected) expect(trigger?.textContent?.replace(`▾`, ``).trim()).toBe(expected)
        else expect(trigger).toBeNull()
      }
      // exports leave out buttons, so a picked property also has a static stand-in for them
      const picked = property_label === `Static` ? undefined : property_label
      const stand_ins = [...document.querySelectorAll(`[data-export-only]`)]
      expect(stand_ins.map((el) => el.textContent?.trim())).toStrictEqual(
        picked ? [picked] : [],
      )
      const static_label = document.querySelector(`.title-row > .label`)
      if (property_label) expect(static_label).toBeNull()
      else expect(static_label?.textContent).toBe(`Static`)
    },
  )

  test.each([undefined, {}, { Public: `#123456`, Partial: `#abcdef` }])(
    `property selection reports intent and loading with categories=%j`,
    async (categories) => {
      const state = $state({
        selected_property_key: `energy`,
        color_scale: { value_range: [0, 10] as Vec2 },
        loading: false,
        show_scale: true,
      })
      const on_property_change = vi.fn()
      mount_bar(bind_props({ property_options, on_property_change, categories }, state))
      await tick()
      const trigger = doc_query<HTMLButtonElement>(`.property-select`)
      await select_option(trigger, `Volume`)
      expect(on_property_change).toHaveBeenCalledExactlyOnceWith(`volume`)
      expect(trigger.textContent).toContain(`Energy`)
      expect(state.color_scale.value_range).toStrictEqual([0, 10])
      state.loading = true
      await tick()
      expect(trigger.disabled).toBe(true)
      Object.assign(state, {
        selected_property_key: `volume`,
        color_scale: { value_range: [10, 20] as Vec2 },
        loading: false,
      })
      await tick()
      expect(trigger.disabled).toBe(false)
      expect(trigger.textContent).toContain(`Volume`)
      if (categories && Object.keys(categories).length) {
        expect(document.querySelector(`.colorbar .bar`)).toBeNull()
        const swatches = [...document.querySelectorAll<HTMLElement>(`.category-legend > span`)]
        expect(
          swatches.map((node) => [
            node.textContent?.trim(),
            node.querySelector(`span`)?.style.color,
          ]),
        ).toStrictEqual([
          [`● Public`, `#123456`],
          [`● Partial`, `#abcdef`],
        ])
      } else expect(tick_texts()).toContain(`20`)
      state.show_scale = false
      await tick()
      expect(document.querySelector(`.colorbar .bar, .category-legend`)).toBeNull()
      expect(trigger.isConnected).toBe(true)
    },
  )

  test.each([false, true])(
    `palette selection waits for the caller to commit (function scheme: %s)`,
    async (function_scale) => {
      const as_scale = (name: D3InterpolateName) =>
        function_scale ? { scheme: get_d3_interpolator(name) } : name
      const state = $state({
        selected_color_scale_key: `plasma`,
        color_scale_options,
        color_scale: as_scale(`interpolatePlasma`),
      })
      const on_color_scale_change = vi.fn()
      mount_bar(bind_props({ on_color_scale_change, steps: 3 }, state))
      await tick()
      const trigger = doc_query<HTMLButtonElement>(`.color-scale-select`)
      const initial_gradient = doc_query(`.bar`).getAttribute(`style`)
      expect(trigger.textContent).toContain(`Plasma`)
      expect(initial_gradient).toContain(d3_sc.interpolatePlasma(0))
      await select_option(trigger, `Inferno`)
      expect(on_color_scale_change).toHaveBeenCalledExactlyOnceWith(`inferno`)
      expect(state.selected_color_scale_key).toBe(`plasma`)
      expect(trigger.textContent).toContain(`Plasma`)
      expect(doc_query(`.bar`).getAttribute(`style`)).toBe(initial_gradient)

      Object.assign(state, {
        selected_color_scale_key: `inferno`,
        color_scale: as_scale(`interpolateInferno`),
      })
      await tick()
      expect(trigger.textContent).toContain(`Inferno`)
      expect(doc_query(`.bar`).getAttribute(`style`)).toContain(d3_sc.interpolateInferno(0))
      Object.assign(state, {
        selected_color_scale_key: `inferno`,
        color_scale_options: [{ key: `inferno`, label: `Updated` }],
        color_scale: as_scale(`interpolateMagma`),
      })
      await tick()
      expect(doc_query(`.color-scale-select`).textContent).toContain(`Updated`)
      expect(doc_query(`.bar`).getAttribute(`style`)).toContain(d3_sc.interpolateMagma(0))
    },
  )
})

// Hovering the placed bar freezes its tween so it can't slide out from under the pointer
test(`ColorBarDecoration registers its element and locks the tween while hovered`, async () => {
  const config = { title: `Energy`, wrapper_style: `left: 12px; top: 34px` }
  const pad = { t: 0, b: 0, l: 0, r: 0 }
  const plot_bounds = { x: 0, y: 0, width: 400, height: 300 }
  const created: { decoration?: PlacedDecoration } = {}
  onTestFinished(
    $effect.root(() => {
      created.decoration = create_colorbar_decoration({
        id: `colorbar`,
        enabled: () => true,
        config: () => config,
        dims: () => plot_bounds,
        decoration_solution: () => ({ base_pad: pad, pad, plot_bounds, placements: [] }),
      })
    }),
  )
  const { decoration } = created
  if (!decoration) throw new Error(`create_colorbar_decoration returned nothing`)
  const set_locked = vi.spyOn(decoration.tween, `set_locked`)
  const target = mount_in_test(ColorBarDecoration, { decoration, color_bar: config })
  await tick() // bind:this lands in an effect
  const wrapper = query(target, `.colorbar-wrapper`)
  expect(decoration.element).toBe(wrapper) // the solver measures this element
  for (const type of [`mouseenter`, `mouseleave`]) wrapper.dispatchEvent(new MouseEvent(type))
  expect(set_locked.mock.calls).toStrictEqual([[true], [false]])
})
