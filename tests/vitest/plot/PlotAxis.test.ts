import PlotAxis from '#lib/plot/core/components/PlotAxis.svelte'
import { export_figure } from 'svelte-widgets/figure-export'
import {
  AXIS_LABEL_HEIGHT,
  resolve_axis_title_layout,
  TITLE_EDGE_AIR,
} from '#lib/plot/core/layout.ts'
import { get_text_metrics_revision } from '#lib/plot/core/text-metrics.ts'
import { TICK_LABEL_HEIGHT } from '#lib/plot/core/tick-layout.ts'
import { type ComponentProps, mount, tick } from 'svelte'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'
import { mock_text_measurement, query } from '../setup.ts'

// Plot geometry shared across cases: plot area is x∈[40,180], y∈[10,70]
const pad = { t: 10, b: 30, l: 40, r: 20 }
const width = 200
const height = 100
const plot_w = width - pad.l - pad.r // 140
const plot_h = height - pad.t - pad.b // 60
const place = (value: number): number => value // identity: data value === pixel
const fonts_descriptor = Object.getOwnPropertyDescriptor(document, `fonts`)
const set_fonts_ready = (ready: Promise<unknown>): void => {
  Object.defineProperty(document, `fonts`, { configurable: true, value: { ready } })
}

type Side = `x` | `x2` | `y` | `y2`

const mount_axis = async (props: Record<string, unknown>): Promise<SVGElement> => {
  const svg = document.createElementNS(`http://www.w3.org/2000/svg`, `svg`)
  document.body.replaceChildren(svg)
  const all_props = { pad, width, height, place, ...props } as ComponentProps<typeof PlotAxis>
  mount(PlotAxis, { target: svg, props: all_props })
  await tick()
  return svg
}

afterEach(() => {
  if (fonts_descriptor) Object.defineProperty(document, `fonts`, fonts_descriptor)
  else Reflect.deleteProperty(document, `fonts`)
})

describe(`PlotAxis`, () => {
  test(`invalidates text metrics for each font readiness cycle`, async () => {
    for (let cycle_idx = 0; cycle_idx < 2; cycle_idx++) {
      const cycle = Promise.withResolvers<undefined>()
      set_fonts_ready(cycle.promise)
      const revision = get_text_metrics_revision()
      await mount_axis({ side: `x`, ticks: [50] })
      expect(get_text_metrics_revision()).toBe(revision)
      cycle.resolve(undefined)
      await vi.waitFor(() => expect(get_text_metrics_revision()).toBeGreaterThan(revision))
    }
  })

  // Codifies the intentionally-normalized tick geometry shared by all plots (tick-mark coords +
  // label offset/anchor/baseline are identical across consumers now). Keyed by child selector;
  // `line` is the tick mark (grid is off by default, so it's the only <line> in the group).
  // text attrs: x, y, text-anchor, dominant-baseline
  test.each([
    [`x`, { y1: `0`, y2: `5` }, [`0`, `12`, `middle`, `hanging`]],
    [`x2`, { y1: `-5`, y2: `0` }, [`0`, `-12`, `middle`, `auto`]],
    [`y`, { x1: `-5`, x2: `0` }, [`-8`, `0`, `end`, `central`]],
    [`y2`, { x1: `0`, x2: `5` }, [`8`, `0`, `start`, `central`]],
  ] as [Side, Record<string, string>, string[]][])(
    `%s axis: normalized tick mark + label geometry`,
    async (side, line_attrs, text_attrs) => {
      const svg = await mount_axis({ side, ticks: [50, 100] })
      const ticks = query(svg, `g.${side}-axis`).querySelectorAll(`g.tick`)
      expect(ticks).toHaveLength(2)
      const tick_line = query(ticks[0], `line`)
      for (const [attr, value] of Object.entries(line_attrs)) {
        expect(tick_line.getAttribute(attr)).toBe(value)
      }
      const text = query(ticks[0], `text`)
      expect(text.hasAttribute(`fill`)).toBe(false) // inherit the chart's foreground
      const text_keys = [`x`, `y`, `text-anchor`, `dominant-baseline`]
      expect(text_keys.map((attr) => text.getAttribute(attr))).toStrictEqual(text_attrs)
    },
  )

  test.each([`x`, `x2`, `y`, `y2`] as Side[])(
    `%s axis: baseline spine toggles`,
    async (side) => {
      const with_spine = await mount_axis({ side, ticks: [50] })
      expect(query(with_spine, `g.${side}-axis`).querySelector(`:scope > line`)).not.toBeNull()

      const without = await mount_axis({ side, ticks: [50], show_baseline: false })
      expect(query(without, `g.${side}-axis`).querySelector(`:scope > line`)).toBeNull()
    },
  )

  test.each([
    [`x`, { y1: `-60`, y2: `0` }],
    [`x2`, { y1: `0`, y2: `${plot_h}` }],
    [`y`, { x1: `0`, x2: `${plot_w}` }],
    [`y2`, { x1: `${-plot_w}`, x2: `0` }],
  ])(`%s axis: grid line spans plot when show_grid`, async (side, expected) => {
    const svg = await mount_axis({ side, ticks: [50], show_grid: true })
    const lines = query(svg, `g.tick`).querySelectorAll(`line`)
    expect(lines).toHaveLength(2) // grid + tick mark
    const grid = lines[0] // grid rendered before the tick mark
    for (const [attr, value] of Object.entries(expected)) {
      expect(grid.getAttribute(attr)).toBe(value)
    }
  })

  test(`inside labels flip anchor/baseline and tick-mark direction`, async () => {
    const axis = { tick_label: { inside: true } }
    const svg = await mount_axis({ side: `y`, ticks: [50], axis })
    const [text, mark] = [query(svg, `g.tick text`), query(svg, `g.tick line`)]
    expect([text.getAttribute(`text-anchor`), text.getAttribute(`x`)]).toStrictEqual([
      `start`,
      `8`,
    ])
    expect([mark.getAttribute(`x1`), mark.getAttribute(`x2`)]).toStrictEqual([`0`, `5`])
  })

  // `domain` culls ticks whose pixel pos is off-plot and hides labels for in-plot ticks outside the
  // data domain (x pixel range is [40,180]: 250 is off-plot -> culled; 150 is on-plot but outside
  // [0,120] -> tick without label). Without `domain`, every finite tick renders with its label.
  test.each([
    [
      `domain culls off-plot ticks, hides out-of-domain labels`,
      { ticks: [50, 100, 150, 250], domain: [0, 120] },
      3,
      2,
    ],
    [`no domain -> all finite ticks render with labels`, { ticks: [50, 100, 250] }, 3, 3],
  ] as [string, Record<string, unknown>, number, number][])(
    `%s`,
    async (_desc, props, n_ticks, n_labels) => {
      const svg = await mount_axis({ side: `x`, ...props })
      expect(svg.querySelectorAll(`g.tick`)).toHaveLength(n_ticks)
      expect(svg.querySelectorAll(`g.tick text`)).toHaveLength(n_labels)
    },
  )

  test(`unit_on_first_tick appends unit to the first actually rendered label`, async () => {
    const svg = await mount_axis({
      side: `y`,
      ticks: [20, 50],
      axis: { unit: `eV` },
      unit_on_first_tick: true,
      domain: [30, 60],
    })
    const texts = svg.querySelectorAll(`g.tick text`)
    expect(texts).toHaveLength(1)
    expect(texts[0]?.textContent).toContain(`eV`)
    expect(texts[0]?.getAttribute(`aria-label`)).toBe(`50 eV`)
  })

  // label_ticks override the formatted value, and stay aligned when non-finite ticks are hidden
  test(`non-finite projected ticks stay hidden with aligned label_ticks`, async () => {
    const svg = await mount_axis({
      side: `x`,
      ticks: [40, 60, 80, 100],
      place: (value: number) =>
        value === 60 ? Number.NaN : value === 80 ? Number.POSITIVE_INFINITY : value,
      label_ticks: { 40: `tick-40`, 60: `tick-60`, 80: `tick-80`, 100: `tick-100` },
    })

    expect(svg.querySelectorAll(`g.tick`)).toHaveLength(2)
    const texts = [...svg.querySelectorAll(`g.tick text`)]
    expect(
      texts.map((text) => [text.getAttribute(`aria-label`), text.textContent?.trim()]),
    ).toStrictEqual([
      [`tick-40`, `tick-40`],
      [`tick-100`, `tick-100`],
    ])
  })

  test(`axis.on_tick_click turns labels into buttons that report the tick value`, async () => {
    const on_tick_click = vi.fn()
    const svg = await mount_axis({
      side: `x`,
      ticks: [50, 100],
      axis: { ticks: { 50: `Γ`, 100: `X` }, on_tick_click, active_tick: 100 },
    })
    const [gamma, x_label] = [...svg.querySelectorAll<SVGTextElement>(`g.tick text`)]
    expect(gamma.getAttribute(`role`)).toBe(`button`)
    expect(gamma.getAttribute(`tabindex`)).toBe(`0`)
    expect(gamma.classList.contains(`clickable`)).toBe(true)
    // only the active tick reads as pressed
    expect(gamma.getAttribute(`aria-pressed`)).toBe(`false`)
    expect(gamma.classList.contains(`active`)).toBe(false)
    expect(x_label.getAttribute(`aria-pressed`)).toBe(`true`)
    expect(x_label.classList.contains(`active`)).toBe(true)

    // the click stays on the label: the plot frame's delegated click handler (selection, pan)
    // must not also see it. Svelte handlers are delegated to the mount root, so propagation
    // is observed past it, at the document
    const bubbled = vi.fn()
    document.addEventListener(`click`, bubbled)
    document.addEventListener(`keydown`, bubbled)
    x_label.dispatchEvent(new MouseEvent(`click`, { bubbles: true }))
    expect(on_tick_click).toHaveBeenCalledWith(100, expect.any(MouseEvent))
    expect(bubbled).not.toHaveBeenCalled()

    // keyboard activation: Enter and Space, other keys ignored
    for (const key of [`Enter`, ` `, `a`]) {
      gamma.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true }))
    }
    expect(on_tick_click).toHaveBeenCalledTimes(3)
    expect(on_tick_click).toHaveBeenLastCalledWith(50, expect.any(KeyboardEvent))
    // Enter/Space are also kept from the frame's keydown (point activation); other keys pass
    expect(bubbled).toHaveBeenCalledTimes(1)
    expect((bubbled.mock.calls[0][0] as KeyboardEvent).key).toBe(`a`)
    document.removeEventListener(`click`, bubbled)
    document.removeEventListener(`keydown`, bubbled)

    // without on_tick_click the labels stay plain text
    const plain = await mount_axis({ side: `x`, ticks: [50], axis: { ticks: { 50: `Γ` } } })
    const label = query(plain, `g.tick text`)
    for (const attr of [`role`, `tabindex`, `aria-pressed`]) {
      expect(label.hasAttribute(attr)).toBe(false)
    }
    expect(label.classList.contains(`clickable`)).toBe(false)
  })

  test(`AxisLabel renders only with a label and coordinates`, async () => {
    const with_label = await mount_axis({
      side: `x`,
      ticks: [50],
      axis: { label: `Energy` },
      label_x: 100,
      label_y: 50,
    })
    const label = query(with_label, `.axis-label.x-label`)
    expect(label.tagName.toLowerCase()).toBe(`text`)
    expect([label.getAttribute(`x`), label.getAttribute(`y`)]).toStrictEqual([`100`, `50`])
    expect(with_label.querySelector(`foreignObject`)).toBeNull()

    const no_coords = await mount_axis({ side: `x`, ticks: [50], axis: { label: `Energy` } })
    expect(no_coords.querySelector(`.axis-label`)).toBeNull()
  })

  test.each([undefined, [{ key: `r`, label: `r` }]])(
    `a description names the title and covers a static one with a hover target (options: %j)`,
    async (options) => {
      const axis = { label: `r`, description: `Distance from the nucleus`, options }
      // wider than the canvas metrics say
      vi.spyOn(SVGGraphicsElement.prototype, `getBBox`).mockReturnValue(
        new DOMRect(0, 0, 300, 20),
      )
      const svg = await mount_axis({ side: `x`, ticks: [], axis, label_x: 50, label_y: 90 })
      const titled = query(svg, options ? `.axis-trigger` : `text.axis-label`)
      expect(titled.getAttribute(`aria-label`)).toMatch(/r: Distance from the nucleus$/)
      expect(svg.querySelectorAll(`.description`)).toHaveLength(options ? 0 : 1)
      const target = query(svg, `foreignObject`)
      if (!options)
        expect([`x`, `width`].map((key) => target.getAttribute(key))).toStrictEqual([
          `-50`,
          `300`,
        ])
    },
  )

  test(`renders static rotated y-axis label as SVG text`, async () => {
    const svg = await mount_axis({
      side: `y`,
      ticks: [50],
      axis: { label: `Energy\nper atom` },
      label_x: 20,
      label_y: 50,
    })
    const label = query(svg, `.axis-label.y-label`)
    expect(label.tagName.toLowerCase()).toBe(`text`)
    expect(label.parentElement?.getAttribute(`transform`)).toBe(`rotate(-90, 20, 50)`)
    expect([...label.children].map(({ textContent }) => textContent?.trim())).toStrictEqual([
      `Energy`,
      `per atom`,
    ])
    // Lines are centered on label_y: first line sits half a line-height above it
    expect([...label.children].map((line) => line.getAttribute(`y`))).toStrictEqual([
      `${50 - AXIS_LABEL_HEIGHT / 2}`,
      `${50 + AXIS_LABEL_HEIGHT / 2}`,
    ])
  })

  // Long titles wrap at the plot width (x) or the fixed vertical budget (y) into tspans
  // centered on label_x; sub/sup markup survives as shifted segments.
  test.each([
    [`x`, 400, 2, 200],
    [`x`, 200, 3, 100],
    [`y`, 200, 3, 123],
  ] as const)(
    `long %s axis title wraps (width=%s)`,
    async (side, plot_width, min_lines, x) => {
      mock_text_measurement()
      const svg = await mount_axis({
        side,
        ticks: [50],
        width: plot_width,
        axis: {
          label: `Formation E<sub>hull</sub> per atom with a deliberately descriptive scientific title`,
        },
        label_x: x,
        label_y: 50,
      })
      const label = query(svg, `.axis-label.${side}-label`)
      expect(label.getAttribute(`x`)).toBe(`${x}`)
      expect(svg.querySelector(`foreignObject`)).toBeNull()
      const lines = [...label.children]
      expect(lines.length).toBeGreaterThanOrEqual(min_lines)
      expect(lines.every((line) => line.getAttribute(`x`) === `${x}`)).toBe(true)
      expect(label.querySelector(`tspan[baseline-shift="sub"]`)?.textContent?.trim()).toBe(
        `hull`,
      )
    },
  )

  // An x/x2 title centred too near an edge (a narrow DOS column's) slides inward to keep
  // TITLE_EDGE_AIR there; one wider than the SVG centres on it. y titles stay put.
  test.each([
    [`x`, 400, 395, `right edge`],
    [`x2`, 400, 2, `left edge`],
    [`x`, 400, 200, `centred`],
    [`x`, 60, 50, `wider than the SVG`],
    [`y`, 400, 395, `y axis`],
  ] as const)(`%s title at %i: %s`, async (side, svg_width, label_x, _desc) => {
    mock_text_measurement()
    const axis = { label: `Electron DOS` }
    const svg = await mount_axis({
      side,
      ticks: [50],
      width: svg_width,
      axis,
      label_x,
      label_y: 50,
    })
    const half = resolve_axis_title_layout(axis, Math.max(svg_width, 200)).width / 2
    const expected =
      side === `y`
        ? label_x
        : svg_width - 2 * TITLE_EDGE_AIR < 2 * half
          ? svg_width / 2
          : Math.min(
              Math.max(label_x, TITLE_EDGE_AIR + half),
              svg_width - TITLE_EDGE_AIR - half,
            )
    const label = query(svg, `.axis-label.${side}-label`)
    expect(Number(label.getAttribute(`x`))).toBeCloseTo(expected, 6)
    if (side !== `y` && label_x !== 200) expect(expected).not.toBe(label_x)
  })

  test.each([
    [`volume`, `Long volume property`, false, `Long volume property (Å³)`],
    [undefined, `Volume`, false, `Select axis…`],
    [`volume`, `Volume`, false, `Volume (Å³)`],
    [undefined, undefined, true, `Select axis…`],
    [`removed`, `Volume`, false, `Select axis…`],
  ] as const)(
    `interactive title key=%s label=%s loading=%s`,
    async (selected_key, volume_label, axis_loading, expected) => {
      mock_text_measurement()
      const on_axis_change = vi.fn()
      const svg = await mount_axis({
        side: `x`,
        ticks: [50],
        axis: {
          options: [
            { key: `energy`, label: `Energy`, unit: `eV` },
            ...(volume_label ? [{ key: `volume`, label: volume_label, unit: `Å³` }] : []),
          ],
          selected_key,
        },
        label_x: 100,
        label_y: 50,
        axis_loading,
        on_axis_change,
      })
      const trigger = query(svg, `button.axis-trigger`)
      const foreign_obj = query(svg, `foreignObject`)
      const wrapper = query(svg, `.interactive-axis-label`)

      expect(trigger.textContent).toContain(expected)
      expect(trigger.getAttribute(`aria-haspopup`)).toBe(`listbox`)
      expect(wrapper.classList.contains(`loading`)).toBe(axis_loading)
      expect(svg.querySelector(`.spinner`) !== null).toBe(axis_loading)
      expect((trigger as HTMLButtonElement).disabled).toBe(axis_loading)
      expect(Number(foreign_obj.getAttribute(`width`))).toBeGreaterThan(expected.length * 7)
      expect(Number(foreign_obj.getAttribute(`height`))).toBe(24) // closed PopoverSelect trigger
      const static_label = query(svg, `text[data-export-only]`)
      expect(static_label.getAttribute(`display`)).toBe(`none`)
      const exported = new DOMParser().parseFromString(
        await (await export_figure(svg, { format: `svg` })).text(),
        `image/svg+xml`,
      )
      expect(exported.querySelector(`foreignObject`)).toBeNull()
      const exported_label = exported.querySelector(`text.axis-label`)
      expect(exported_label?.textContent).toContain(expected)
      expect(exported_label?.hasAttribute(`display`)).toBe(false)
      expect(svg.contains(foreign_obj)).toBe(true)
      expect(static_label.getAttribute(`display`)).toBe(`none`)
      // Clicks on the title must not start a pan/zoom drag on the host plot (Svelte delegates
      // mousedown, so the stop is observable on the event rather than via a native ancestor)
      const stop_spy = vi.spyOn(MouseEvent.prototype, `stopPropagation`)
      wrapper.dispatchEvent(new MouseEvent(`mousedown`, { bubbles: true }))
      expect(stop_spy).toHaveBeenCalledTimes(1)
      if (!axis_loading && selected_key !== `volume`) {
        const button = trigger as HTMLButtonElement
        button.focus()
        button.click()
        await tick()
        button.dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowDown`, bubbles: true }))
        await tick()
        const first_option = document.querySelector<HTMLButtonElement>(`[role="option"]`)
        expect(document.activeElement).toBe(first_option)
        first_option?.dispatchEvent(
          new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }),
        )
        await tick()
        expect(on_axis_change).toHaveBeenCalledExactlyOnceWith(`energy`)
      }
    },
  )

  // Regression guard: x and x2 rotate their tick labels to opposite anchors.
  test.each([
    [`x`, `start`],
    [`x2`, `end`],
  ])(`%s rotated tick label anchors to %s`, async (side, anchor) => {
    const axis = { tick_label: { rotation: 45 } }
    const svg = await mount_axis({ side, ticks: [100], axis })
    const text = query(svg, `g.tick text`)
    expect(text.getAttribute(`text-anchor`)).toBe(anchor)
    expect(text.getAttribute(`transform`)).toContain(`rotate(45`)
  })

  // Long names at 20px pitch, wide enough (once text is measurable) to always auto-rotate
  const cats = [`QUEUE_HOLD`, `PENDING`, `RUNNING`, `COMPLETED`, `CANCELLED`]
  const mount_measured_axis = (props: Record<string, unknown>): Promise<SVGElement> => {
    mock_text_measurement()
    return mount_axis({
      ticks: cats.map((_cat, idx) => 50 + idx * 20),
      label_ticks: Object.fromEntries(cats.map((cat, idx) => [50 + idx * 20, cat])),
      ...props,
    })
  }

  test.each([
    [`x`, false, -1],
    [`x`, true, 1],
    [`x2`, false, 1],
    [`x2`, true, -1],
  ] as const)(`auto-rotated %s labels (inside=%s) trail left`, async (side, inside, sign) => {
    const svg = await mount_measured_axis({
      side,
      axis: { tick_label: { inside, auto_layout: { strategies: [`rotate`] } } },
    })
    const text = query(svg, `g.tick:nth-of-type(3) text`)
    const transform = text.getAttribute(`transform`) ?? ``
    const degrees = Number(/rotate\((?<deg>[-\d.]+),/.exec(transform)?.groups?.deg)
    expect(Math.sign(degrees)).toBe(sign)
    expect(text.getAttribute(`text-anchor`)).toBe(`end`)
  })

  test.each([
    [`x`, [`0`, `${TICK_LABEL_HEIGHT}`]],
    [`x2`, [`${-TICK_LABEL_HEIGHT}`, `${TICK_LABEL_HEIGHT}`]],
  ] as const)(`%s axis wraps a long semantic label upright`, async (side, expected_dy) => {
    const labels = [`PENDING`, `CANCELLED by 2054`]
    const svg = await mount_measured_axis({
      side,
      ticks: [50, 150],
      label_ticks: { 50: labels[0], 150: labels[1] },
      axis: { tick_label: { auto_layout: { strategies: [`wrap`] } } },
    })
    const texts = svg.querySelectorAll(`g.tick text`)
    expect(texts).toHaveLength(2)
    expect(svg.querySelectorAll(`g.tick > line`)).toHaveLength(2)
    expect(texts[1].getAttribute(`transform`)).toBeNull()
    expect(texts[1].getAttribute(`text-anchor`)).toBe(`middle`)
    expect(texts[1].getAttribute(`aria-label`)).toBe(`CANCELLED by 2054`)
    const lines = texts[1].querySelectorAll(`tspan`)
    expect([...lines].map((line) => line.textContent?.trim())).toStrictEqual([
      `CANCELLED`,
      `by 2054`,
    ])
    expect([...lines].map((line) => line.getAttribute(`dy`))).toStrictEqual(expected_dy)
    expect([...lines].map((line) => line.getAttribute(`x`))).toStrictEqual([`0`, `0`])
    expect([...lines].every((line) => line.getAttribute(`aria-hidden`) === `true`)).toBe(true)
  })

  test(`adaptive thinning hides crowded labels but keeps their full text`, async () => {
    mock_text_measurement()
    const labels = [`Alpha label`, `Beta label`, `Gamma label`, `Delta label`]
    const svg = await mount_axis({
      side: `x`,
      ticks: [40, 75, 80, 180],
      label_ticks: Object.fromEntries(
        [40, 75, 80, 180].map((tick_value, idx) => [tick_value, labels[idx]]),
      ),
      axis: {
        tick_label: {
          auto_layout: {
            strategies: [`thin`],
            min_visible_ticks: 2,
            endpoint_policy: `preserve`,
          },
        },
      },
    })
    const texts = svg.querySelectorAll(`g.tick text`)
    expect(texts).toHaveLength(2)
    expect([...texts].map((text) => text.getAttribute(`aria-label`))).toStrictEqual([
      `Alpha label`,
      `Delta label`,
    ])
  })

  test(`y-axis labels use the shared multiline layout`, async () => {
    mock_text_measurement()
    const svg = await mount_axis({
      side: `y`,
      ticks: [50],
      label_ticks: { 50: `Formation Energy` },
      axis: {
        tick_label: { max_lines: 2, auto_layout: { strategies: [`wrap`], max_band: 70 } },
      },
    })
    const lines_of = (text: Element) => [...text.querySelectorAll(`tspan`)]
    const text = query(svg, `g.tick text`)
    expect(text.getAttribute(`aria-label`)).toBe(`Formation Energy`)
    expect(lines_of(text).map((line) => line.textContent)).toStrictEqual([
      `Formation`,
      `Energy`,
    ])
    expect(lines_of(text).map((line) => line.getAttribute(`dy`))).toStrictEqual([`-8`, `16`])

    // Regression: the vertical wrap width was the NARROWEST label on the axis, so the 7px `E`
    // tick shrank the wrap target for every other label and over-wrapped them. The band cap
    // (70px) is the wrap target; `Band Gap Ev` (77px) splits in two, not three.
    const mixed = await mount_axis({
      side: `y`,
      ticks: [15, 50],
      label_ticks: { 15: `E`, 50: `Band Gap Ev` },
      axis: {
        tick_label: { max_lines: 3, auto_layout: { strategies: [`wrap`], max_band: 70 } },
      },
    })
    const [short_text, wide_text] = [...mixed.querySelectorAll(`g.tick text`)]
    expect(short_text.getAttribute(`aria-label`)).toBe(`E`)
    expect(lines_of(wide_text).map((line) => line.textContent)).toStrictEqual([
      `Band`,
      `Gap Ev`,
    ])
  })

  test(`edge labels anchor inward`, async () => {
    mock_text_measurement()
    const svg = await mount_axis({
      side: `x`,
      ticks: [0, width],
      label_ticks: { 0: `Leading`, [width]: `Trailing` },
      axis: { tick_label: { auto_layout: { strategies: [`upright`] } } },
    })
    expect(
      [...svg.querySelectorAll(`g.tick text`)].map((text) => text.getAttribute(`text-anchor`)),
    ).toStrictEqual([`start`, `end`])
  })

  // tilted wrapped stacks grow away from the baseline, upright (±90°) ones center on the tick
  test.each([
    [`x`, -45, `0`],
    [`x2`, 45, `${-2 * TICK_LABEL_HEIGHT}`],
    [`x`, -90, `${-1.5 * TICK_LABEL_HEIGHT}`],
    [`x2`, 90, `${-0.5 * TICK_LABEL_HEIGHT}`],
  ] as const)(
    `%s axis places %s° rotated wrapped lines`,
    async (side, rotation_deg, first_dy) => {
      const label = `ABCDEFGHIJK\nLMNOPQRSTUV\nWXYZABCDEFG`
      const svg = await mount_measured_axis({
        side,
        ticks: [40, 120, 200, 280],
        width: 380,
        label_ticks: Object.fromEntries(
          [40, 120, 200, 280].map((tick_value) => [tick_value, label]),
        ),
        axis: { tick_label: { rotation: rotation_deg } },
      })
      const text = query(svg, `g.tick text`)
      const transform = text.getAttribute(`transform`) ?? ``
      expect(transform).toMatch(/^rotate\(/)
      const rotation = Number(/rotate\((?<degrees>[-\d.]+)/.exec(transform)?.groups?.degrees)
      expect(rotation).toBe(rotation_deg)
      expect(text.querySelector(`tspan`)?.getAttribute(`dy`)).toBe(first_dy)
    },
  )
})
