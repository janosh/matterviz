import PlotTitle from '#lib/plot/core/components/PlotTitle.svelte'
import type { PlotTitleConfig } from '#lib/plot/core/plot-title.ts'
import { type ComponentProps, mount, unmount } from 'svelte'
import { beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { mock_canvas_context, mock_text_measurement } from '../setup.ts'

const mount_title = (
  config: PlotTitleConfig | null | undefined,
  props: Partial<ComponentProps<typeof PlotTitle>> = {},
) => {
  const svg = document.createElementNS(`http://www.w3.org/2000/svg`, `svg`)
  document.body.append(svg)
  const component = mount(PlotTitle, {
    target: svg,
    props: { config, width: 100, x: 0, y: 0, ...props },
  })
  return { component, svg }
}

// The global setup clears the DOM and the text-metrics cache before each test
beforeEach(() => mock_text_measurement(5))
describe(`PlotTitle`, () => {
  test(`renders wrapped title and subtitle as export-friendly SVG text`, async () => {
    const { component, svg } = mount_title(
      {
        text: `alpha beta gamma`,
        subtitle: `details here`,
        align: `end`,
        gap: 7,
        font: { font_size: 10, line_height: 12, font_weight: `700` },
        subtitle_font: { font_size: 8, line_height: 10, font_style: `italic` },
      },
      { width: 50, x: 10, y: 5 },
    )

    const title = svg.querySelector(`text.plot-title-text`)
    const subtitle = svg.querySelector(`text.plot-subtitle-text`)
    const title_lines = [...(title?.querySelectorAll(`text > tspan`) ?? [])]
    expect(title_lines.map((line) => line.textContent)).toStrictEqual([`alpha beta`, `gamma`])
    expect(subtitle?.querySelectorAll(`text > tspan`)).toHaveLength(2)
    const attrs = [`font-size`, `font-weight`, `text-anchor`, `x`]
    expect(attrs.map((attr) => title?.getAttribute(attr))).toStrictEqual([
      `10`,
      `700`,
      `end`,
      `60`,
    ])
    expect(subtitle?.getAttribute(`font-style`)).toBe(`italic`)
    expect(title?.hasAttribute(`font-family`)).toBe(false) // the plot's own
    expect(svg.querySelector(`foreignObject`)).toBeNull()
    expect(Number(subtitle?.querySelector(`tspan`)?.getAttribute(`y`))).toBeGreaterThan(
      Number(title_lines[1]?.getAttribute(`y`)),
    )
    await unmount(component)
  })

  test(`shifts sub- and superscripts and sets the font family asked for`, async () => {
    const { component, svg } = mount_title(
      { text: `Li<sub>2</sub>O 10<sup>5</sup>`, font: { font_family: `Serif` } },
      { width: 500 },
    )
    const parts = [...svg.querySelectorAll(`.plot-title-text > tspan > tspan`)]
    expect(
      parts.map((part) => [part.textContent, part.getAttribute(`baseline-shift`)]),
    ).toStrictEqual([
      [`Li`, null],
      [`2`, `sub`],
      [`O 10`, null],
      [`5`, `super`],
    ])
    expect(svg.querySelector(`.plot-title-text`)?.getAttribute(`font-family`)).toBe(`Serif`)
    await unmount(component)
  })

  test(`keeps full title and subtitle labels accessible after visual truncation`, async () => {
    const full_title = `A long measured title`
    const full_sub = `A descriptive subtitle`
    const { component, svg } = mount_title(
      {
        text: full_title,
        subtitle: full_sub,
        max_lines: 1,
        font: { font_size: 10, line_height: 12 },
        subtitle_font: { font_size: 9, line_height: 11 },
      },
      { width: 45 },
    )

    const title = svg.querySelector(`text.plot-title-text`)
    const subtitle = svg.querySelector(`text.plot-subtitle-text`)
    const aria = [`role`, `aria-level`, `aria-label`]
    expect(aria.map((attr) => title?.getAttribute(attr))).toStrictEqual([
      `heading`,
      `2`,
      full_title,
    ])
    expect(aria.map((attr) => subtitle?.getAttribute(attr))).toStrictEqual([
      `note`,
      null,
      full_sub,
    ])
    expect([title, subtitle].map((text) => text?.textContent?.at(-1))).toStrictEqual([
      `…`,
      `…`,
    ])
    expect(
      [...svg.querySelectorAll(`text > tspan`)].every(
        (line) => line.getAttribute(`aria-hidden`) === `true`,
      ),
    ).toBe(true)
    await unmount(component)
  })

  test(`remeasures after document fonts become ready`, async () => {
    vi.restoreAllMocks()
    let pixels_per_character = 5
    mock_canvas_context({
      measureText: (text: string) => ({
        width: Array.from(text).length * pixels_per_character,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    })
    let resolve_fonts: (() => void) | undefined
    const ready = new Promise<void>((resolve) => {
      resolve_fonts = resolve
    })
    const original_fonts = Object.getOwnPropertyDescriptor(document, `fonts`)
    Object.defineProperty(document, `fonts`, { value: { ready }, configurable: true })

    try {
      const { component, svg } = mount_title(
        { text: `alpha beta`, font: { font_size: 10, line_height: 12 } },
        { width: 50 },
      )
      expect(svg.querySelectorAll(`.plot-title-text > tspan`)).toHaveLength(1)

      pixels_per_character = 6
      resolve_fonts?.()
      await vi.waitFor(() =>
        expect(svg.querySelectorAll(`.plot-title-text > tspan`)).toHaveLength(2),
      )
      expect(
        [...svg.querySelectorAll(`.plot-title-text > tspan`)].map((line) => line.textContent),
      ).toStrictEqual([`alpha`, `beta`])
      await unmount(component)
    } finally {
      if (original_fonts) Object.defineProperty(document, `fonts`, original_fonts)
      else Reflect.deleteProperty(document, `fonts`)
    }
  })
})
