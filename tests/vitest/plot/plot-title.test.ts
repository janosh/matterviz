import { resolve_plot_title, type PlotTitleMeasure } from '#lib/plot/core/plot-title.ts'
import { clear_text_metrics_cache } from '#lib/plot/core/text-metrics.ts'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { mock_canvas_context } from '../setup.ts'

const fixed_width_measure =
  (pixels_per_character: number): PlotTitleMeasure =>
  (text, font) => ({
    text,
    width: Array.from(text).length * pixels_per_character,
    ascent: font.font_size * 0.8,
    descent: font.font_size * 0.2,
    height: font.font_size,
    ink_ascent: font.font_size * 0.8,
    ink_descent: font.font_size * 0.2,
    source: `fallback`,
  })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe(`resolve_plot_title`, () => {
  it.each([
    [200, 0.78],
    [450, 0.56 + 450 / 1364],
    [900, 1],
  ])(`default fonts of a %i px wide plot are %f of full size`, (width, scale) => {
    const { title, subtitle } = resolve_plot_title({ text: `A`, subtitle: `b` }, { width })
    expect(title?.font.font_size).toBeCloseTo(18 * scale, 9)
    expect(title?.font.line_height).toBeCloseTo(22 * scale, 9)
    expect(subtitle?.font.font_size).toBeCloseTo(13 * scale, 9)
    const font = { font_size: 20 }
    const custom = { text: `A`, subtitle: `b`, font, subtitle_font: font }
    const sized = resolve_plot_title(custom, { width })
    // a custom size keeps its line spacing at any width
    expect([sized.title?.font.font_size, sized.subtitle?.font.font_size]).toStrictEqual([
      20, 20,
    ])
    expect(sized.title?.font.line_height).toBeCloseTo((20 * 22) / 18, 9)
    expect(sized.subtitle?.font.line_height).toBeCloseTo((20 * 17) / 13, 9)
  })

  // the last row truncates by grapheme: the ellipsis must never strand a combining mark
  it.each([
    [`alpha beta gamma`, undefined, 50, [`alpha beta`, `gamma`]],
    [`abcdefghij`, undefined, 20, [`abcd`, `efgh`, `ij`]],
    [`alpha beta gamma delta`, 1, 50, [`alpha bet…`]],
    [`cafe\u0301 bar`, 1, 25, [`caf…`]], // codespell:ignore caf
  ] as const)(`wraps %j with max_lines=%s into %i px`, (text, max_lines, width, expected) => {
    const { title, block_height } = resolve_plot_title(
      { text, max_lines, font: { font_size: 10, line_height: 12 } },
      { width },
      fixed_width_measure(5),
    )
    expect(title?.lines.map((line) => line.text)).toStrictEqual(expected)
    expect(title?.lines.every((line) => line.width <= width)).toBe(true)
    expect(title?.label).toBe(text)
    expect(block_height).toBe(12 * expected.length)
  })

  it(`reads a title's markup: shifted segments, entities, a numeric font weight`, () => {
    const { title, subtitle } = resolve_plot_title(
      {
        text: ` E<sub>F</sub> shift `,
        subtitle: `x &lt; 1`,
        font: { font_weight: 400 as unknown as string },
      },
      { width: 500 },
      fixed_width_measure(5),
    )
    expect([title?.label, subtitle?.label]).toStrictEqual([`EF shift`, `x < 1`])
    expect(title?.lines.map((line) => line.text)).toStrictEqual([`EF shift`])
    expect(title?.lines[0].segments).toMatchObject([
      { text: `E` },
      { text: `F`, shift: `sub` },
      { text: ` shift` },
    ])
    expect(title?.font.font_weight).toBe(`400`)
  })

  it.each([
    [30, [{ text: `ab` }, { text: `cd`, shift: `sub` }, { text: `e` }, { text: `…` }]],
    [20, [{ text: `ab` }, { text: `c`, shift: `sub` }, { text: `…` }]],
  ])(`a title cut to %i px keeps its shifts`, (width, segments) => {
    const { title } = resolve_plot_title(
      { text: `ab<sub>cd</sub>efghij`, max_lines: 1, font: { font_size: 10 } },
      { width },
      fixed_width_measure(5),
    )
    expect(title?.lines[0].segments).toMatchObject(segments)
  })

  it.each([
    [`start`, 10],
    [`middle`, 60],
    [`end`, 110],
  ] as const)(`align=%s anchors every line at x=%i`, (align, expected_x) => {
    const layout = resolve_plot_title(
      { text: `Title`, subtitle: `Subtitle`, align },
      { x: 10, y: 8, width: 100 },
      fixed_width_measure(5),
    )

    expect(layout.align).toBe(align)
    const lines = [...(layout.title?.lines ?? []), ...(layout.subtitle?.lines ?? [])]
    expect(lines).toHaveLength(2)
    expect(lines.every(({ x: coord_x }) => coord_x === expected_x)).toBe(true)
  })

  it(`positions a separately styled subtitle after the measured title block and gap`, () => {
    const layout = resolve_plot_title(
      {
        text: `Main`,
        subtitle: `Details`,
        gap: 5,
        font: { font_family: `Title Font`, font_size: 16, line_height: 20 },
        subtitle_font: {
          font_family: `Subtitle Font`,
          font_size: 9,
          line_height: 12,
          font_style: `italic`,
        },
      },
      { x: 4, y: 7, width: 200 },
      fixed_width_measure(4),
    )

    expect(layout.title).toMatchObject({
      y: 7,
      height: 20,
      font: { font_family: `Title Font`, font_size: 16, line_height: 20 },
    })
    expect(layout.subtitle).toMatchObject({
      y: 32,
      height: 12,
      font: {
        font_family: `Subtitle Font`,
        font_size: 9,
        line_height: 12,
        font_style: `italic`,
      },
    })
    expect(layout.block_height).toBe(37)
  })

  it.each([
    [`undefined`, undefined],
    [`null`, null],
    [`empty object`, {}],
    [`blank strings`, { text: `  `, subtitle: `\n` }],
  ] as const)(`returns an empty zero-height layout for %s config`, (_name, config) => {
    const layout = resolve_plot_title(config, { width: 100 }, fixed_width_measure(5))
    expect(layout.title).toBeNull()
    expect(layout.subtitle).toBeNull()
    expect(layout.block_height).toBe(0)
  })

  it(`reflows when text metrics change`, () => {
    let pixels_per_character = 5
    mock_canvas_context({
      measureText: (text: string) => ({
        width: Array.from(text).length * pixels_per_character,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    })
    const config = { text: `alpha beta`, font: { font_size: 10, line_height: 12 } }
    const compact = resolve_plot_title(config, { width: 50 })
    pixels_per_character = 6
    // measurements are memoised, so changed glyph widths only land after an invalidation
    clear_text_metrics_cache()
    const expanded = resolve_plot_title(config, { width: 50 })

    expect(compact.title?.lines.map(({ text }) => text)).toStrictEqual([`alpha beta`])
    expect(expanded.title?.lines.map(({ text }) => text)).toStrictEqual([`alpha`, `beta`])
    expect(compact.block_height).toBe(12)
    expect(expanded.block_height).toBe(24)
  })

  it(`uses deterministic text-metrics fallbacks during SSR`, () => {
    vi.stubGlobal(`document`, undefined)
    const layout = resolve_plot_title(
      { text: `A🙂`, font: { font_size: 10, line_height: 12 } },
      { width: 100 },
    )
    expect(layout.title?.lines).toMatchObject([
      { text: `A🙂`, width: 12, ascent: 8, descent: 2, source: `fallback` },
    ])
    expect(layout.title?.lines[0].y).toBe(9)
  })

  it.each([
    [`max_lines`, { max_lines: 0 }, { width: 100 }],
    [`gap`, { gap: -1 }, { width: 100 }],
    [`width`, {}, { width: NaN }],
    [`x must be finite`, {}, { width: 100, x: Infinity }],
    [`y must be finite`, {}, { width: 100, y: NaN }],
  ] as const)(`rejects invalid %s with a RangeError`, (message, config, input) => {
    const resolve = () => resolve_plot_title(config, input, fixed_width_measure(5))
    expect(resolve).toThrow(RangeError)
    expect(resolve).toThrow(message)
  })
})
