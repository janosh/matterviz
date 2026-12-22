import type { FontSpec } from '#lib/plot/core/text-metrics.ts'
import {
  clear_text_metrics_cache,
  DEFAULT_FONT_SPEC,
  font_spec_to_css,
  get_text_metrics_revision,
  invalidate_text_metrics_after_fonts_ready,
  measure_text_line,
  on_fonts_ready,
  resolve_font_size_css,
  resolve_font_spec,
  wrap_text_paragraph,
} from '#lib/plot/core/text-metrics.ts'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { mock_canvas_context } from '../setup.ts'

const TEST_FONT: FontSpec = {
  font_family: `"Inter", sans-serif`,
  font_size: 16,
  font_style: `italic`,
  font_variant: `small-caps`,
  font_weight: `700`,
  font_stretch: `condensed`,
  line_height: 24,
}

const mock_canvas = () => {
  const measure_text = vi.fn((text: string) => ({
    width: text.length * 5,
    fontBoundingBoxAscent: 11,
    fontBoundingBoxDescent: 4,
    actualBoundingBoxAscent: text === `_` ? -2 : 9, // `_` inks wholly below the baseline
    actualBoundingBoxDescent: 3,
  }))
  return { context: mock_canvas_context({ measureText: measure_text }), measure_text }
}

describe(`text metrics`, () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([`html`, `svg`] as const)(`resolves computed %s fonts`, (element_type) => {
    const element =
      element_type === `html`
        ? document.createElement(`div`)
        : document.createElementNS(`http://www.w3.org/2000/svg`, `text`)
    const style_spy = vi
      .spyOn(window, `getComputedStyle`)
      .mockReturnValue({
        fontFamily: TEST_FONT.font_family,
        fontSize: `${TEST_FONT.font_size}px`,
        fontStyle: TEST_FONT.font_style,
        fontVariant: TEST_FONT.font_variant,
        fontWeight: TEST_FONT.font_weight,
        fontStretch: TEST_FONT.font_stretch,
        lineHeight: `${TEST_FONT.line_height}px`,
      } as CSSStyleDeclaration)

    expect(resolve_font_spec(element)).toEqual(TEST_FONT)
    expect(style_spy).toHaveBeenCalledWith(element)
    expect(font_spec_to_css(TEST_FONT)).toBe(
      `italic small-caps 700 condensed 16px "Inter", sans-serif`,
    )
  })

  it.each([
    [`tabular-nums`, ``],
    [`small-caps tabular-nums`, `small-caps `],
    [`all-small-caps`, ``],
  ])(
    `preserves the canvas weight and family with font-variant %s`,
    (font_variant, variant) => {
      expect(font_spec_to_css({ ...TEST_FONT, font_variant })).toBe(
        `italic ${variant}700 condensed 16px "Inter", sans-serif`,
      )
    },
  )

  it.each([
    [`50%`, `ultra-condensed`],
    [`62.5%`, `extra-condensed`],
    [`75%`, `condensed`],
    [`87.5%`, `semi-condensed`],
    [`100%`, `normal`],
    [`112.5%`, `semi-expanded`],
    [`125%`, `expanded`],
    [`150%`, `extra-expanded`],
    [`200%`, `ultra-expanded`],
  ])(`normalizes browser font stretch %s to %s`, (percentage, keyword) => {
    const prefix = keyword === `normal` ? `` : `${keyword} `
    expect(font_spec_to_css({ ...DEFAULT_FONT_SPEC, font_stretch: percentage })).toBe(
      `${prefix}12px sans-serif`,
    )
  })

  it.each([
    [`12px`, 16, 12],
    [`12`, 16, 12],
    [`1.5em`, 20, 30],
    [`1.5rem`, 20, 24], // rem scales the root's 16 px, not the parent
    [`150%`, 20, 30],
    [`12pt`, 16, 16],
    [undefined, 18, 18],
  ] as const)(`resolve_font_size_css(%j, %j) = %j`, (value, parent, expected) => {
    expect(resolve_font_size_css(value, parent)).toBe(expected)
  })

  it(`preserves browser font stretch and resolves unitless line heights`, () => {
    const element = document.createElement(`span`)
    const computed_style = {
      fontFamily: ``,
      fontSize: `20px`,
      fontStyle: ``,
      fontVariant: ``,
      fontWeight: ``,
      fontStretch: `100%`,
      lineHeight: `normal`,
    } as CSSStyleDeclaration
    vi.spyOn(window, `getComputedStyle`).mockReturnValue(computed_style)

    expect(resolve_font_spec(element)).toEqual({
      ...DEFAULT_FONT_SPEC,
      font_size: 20,
      font_stretch: `100%`,
      line_height: 20 * (DEFAULT_FONT_SPEC.line_height / DEFAULT_FONT_SPEC.font_size),
    })

    computed_style.lineHeight = `1.5`
    expect(resolve_font_spec(element).line_height).toBe(30)
  })

  it(`caches measurements per font until cleared, bumping the revision`, () => {
    const { context, measure_text } = mock_canvas()
    const other_font = { ...TEST_FONT, font_size: 20, line_height: 30 }
    const revision_before = get_text_metrics_revision()

    const first = measure_text_line(`cache me`, TEST_FONT)
    expect(measure_text_line(`cache me`, TEST_FONT)).toBe(first)
    expect(first).toMatchObject({
      width: 40,
      // the font box sizes lines; the glyphs' own ink is kept apart for tight leader lines
      ascent: 11,
      descent: 4,
      height: 15,
      ink_ascent: 9,
      ink_descent: 3,
      source: `canvas`,
    })
    expect(measure_text_line(`cache me`, other_font).width).toBe(40)
    expect(measure_text).toHaveBeenCalledTimes(2)
    expect(context.font).toBe(`italic small-caps 700 condensed 20px "Inter", sans-serif`)

    expect(clear_text_metrics_cache()).toBe(revision_before + 1)
    expect(get_text_metrics_revision()).toBe(revision_before + 1)
    measure_text_line(`cache me`, TEST_FONT)
    expect(measure_text).toHaveBeenCalledTimes(3)
    expect(measure_text_line(`_`, TEST_FONT).ink_ascent).toBe(-2)
  })

  // a canvas ignores a font shorthand it can't parse and keeps the previous font: a label in
  // `var(--font)` after a 30 px title was measured (and cached) three times too wide
  it(`measures an unparsable font family at its own size, whatever came before`, () => {
    let canvas_px = 10
    const context = mock_canvas_context({
      measureText: (text: string) => ({ width: text.length * canvas_px }),
    })
    Object.defineProperty(context, `font`, {
      set: (value: string) => {
        if (!/var\(|inherit/.test(value)) canvas_px = Number(value.split(`px`)[0])
      },
    })
    const title_font = { ...DEFAULT_FONT_SPEC, font_size: 30 }
    const var_font = { ...DEFAULT_FONT_SPEC, font_family: `var(--label-font)`, font_size: 10 }
    clear_text_metrics_cache()
    // alternating with a parseable font, then the same one again
    const fonts = [title_font, var_font, title_font, var_font, var_font]
    const widths = [`title`, `label`, `title 2`, `label 2`, `label three`].map(
      (text, idx) => measure_text_line(text, fonts[idx]).width,
    )
    expect(widths).toEqual([150, 50, 210, 70, 110])
    clear_text_metrics_cache()
  })

  it.each([
    [`word boundaries`, `alpha beta gamma`, 50, false, [`alpha beta`, `gamma`]],
    [`no-break spaces`, `10\u00A0eV 20\u202FkPa`, 30, false, [`10\u00A0eV`, `20\u202FkPa`]],
    [`overlong words`, `abcdefghij`, 20, false, [`abcd`, `efgh`, `ij`]],
    [`overlong words by grapheme`, `xe\u0301yz`, 10, false, [`x`, `e\u0301`, `yz`]],
    [`non-positive widths`, `alpha beta`, 0, false, [`alpha beta`]],
    [`discarded empty paragraphs`, `   `, 50, false, []],
    [`preserved empty paragraphs`, `   `, 50, true, [``]],
  ] as const)(
    `wraps %s with shared greedy semantics`,
    (_name, paragraph, width, preserve_empty_line, expected) => {
      const measure = (text: string) => ({ width: Array.from(text).length * 5 })
      expect(
        wrap_text_paragraph(paragraph, width, TEST_FONT, measure, preserve_empty_line),
      ).toEqual(expected)
    },
  )

  it(`invalidates only after font readiness resolves`, async () => {
    const { measure_text } = mock_canvas()
    let resolve_ready: (() => void) | undefined
    const ready = new Promise<void>((resolve) => {
      resolve_ready = resolve
    })
    const revision_before = get_text_metrics_revision()
    measure_text_line(`web font`, TEST_FONT)

    const invalidation = invalidate_text_metrics_after_fonts_ready({ ready })
    measure_text_line(`web font`, TEST_FONT)
    expect(measure_text).toHaveBeenCalledTimes(1)
    expect(get_text_metrics_revision()).toBe(revision_before)

    resolve_ready?.()
    await expect(invalidation).resolves.toBe(revision_before + 1)
    measure_text_line(`web font`, TEST_FONT)
    expect(measure_text).toHaveBeenCalledTimes(2)
  })

  // Every axis and plot title asks for this independently. One clear per readiness cycle
  // keeps a page of many plots from re-running all their layouts once per component.
  it(`clears once per readiness cycle no matter how many callers ask`, async () => {
    mock_canvas()
    const ready = Promise.resolve()
    const revision_before = get_text_metrics_revision()

    const revisions = await Promise.all(
      Array.from({ length: 5 }, () => invalidate_text_metrics_after_fonts_ready({ ready })),
    )
    expect(revisions).toEqual(Array.from({ length: 5 }, () => revision_before + 1))
    expect(get_text_metrics_revision()).toBe(revision_before + 1)

    // a plot mounting after resolution reuses the memo rather than clearing again
    await expect(invalidate_text_metrics_after_fonts_ready({ ready })).resolves.toBe(
      revision_before + 1,
    )
    expect(get_text_metrics_revision()).toBe(revision_before + 1)

    // a later font load hands out a new `ready`, which must invalidate again
    await expect(
      invalidate_text_metrics_after_fonts_ready({ ready: Promise.resolve() }),
    ).resolves.toBe(revision_before + 2)
  })

  // A memoized rejection would be replayed forever, wedging invalidation for that FontFaceSet
  it(`evicts a rejected readiness instead of caching it`, async () => {
    mock_canvas()
    let reject_ready: (() => void) | undefined
    const ready = new Promise<void>((_resolve, reject) => {
      reject_ready = () => reject(new Error(`font load failed`))
    })
    const revision_before = get_text_metrics_revision()

    const failed = invalidate_text_metrics_after_fonts_ready({ ready })
    reject_ready?.()
    await expect(failed).rejects.toThrow(`font load failed`)

    // a fresh promise rather than the memoized one proves the entry was dropped
    const retried = invalidate_text_metrics_after_fonts_ready({ ready })
    expect(retried).not.toBe(failed)
    await expect(retried).rejects.toThrow(`font load failed`)
    await expect(
      invalidate_text_metrics_after_fonts_ready({ ready: Promise.resolve() }),
    ).resolves.toBe(revision_before + 1)
  })

  // Components return the cleanup from onMount/$effect: one unmounted before fonts land must
  // not write its state, while a mounted one hears the new revision
  it(`on_fonts_ready reports the revision unless cancelled first`, async () => {
    mock_canvas()
    let resolve_ready: (() => void) | undefined
    const ready = new Promise<void>((resolve) => {
      resolve_ready = resolve
    })
    const [kept, cancelled] = [vi.fn(), vi.fn()]
    on_fonts_ready(kept, { ready })
    on_fonts_ready(cancelled, { ready })()
    const revision = invalidate_text_metrics_after_fonts_ready({ ready })
    resolve_ready?.()
    const expected = await revision
    await Promise.resolve() // let the hooks' own `then` callbacks run
    expect(kept).toHaveBeenCalledExactlyOnceWith(expected)
    expect(cancelled).not.toHaveBeenCalled()
  })

  it(`returns deterministic SSR metrics without touching browser globals`, async () => {
    const font = { ...DEFAULT_FONT_SPEC, font_size: 10, line_height: 15 }
    vi.stubGlobal(`document`, undefined)

    expect(resolve_font_spec(null, font)).toEqual(font)
    expect([measure_text_line(`A🙂`, font), measure_text_line(`x`, font)]).toMatchObject([
      { text: `A🙂`, width: 12, ascent: 8, descent: 2, ink_ascent: 8, source: `fallback` },
      { text: `x`, width: 6, ascent: 8, descent: 2, ink_descent: 2, source: `fallback` },
    ])
    const revision_before = get_text_metrics_revision()
    await expect(invalidate_text_metrics_after_fonts_ready()).resolves.toBe(revision_before)
  })
})
