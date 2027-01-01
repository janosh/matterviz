import { globSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vite-plus/test'

// Browsers ring a focused SVG element's bounding box, which reads as a stray rectangle around a
// whole plot or a pie slice. Focusable plots drop that outline on pointer focus only; focusable
// plot items trade it for a shape-tracing stroke so keyboard users still see which item has focus.

// comments stripped, so a commented-out declaration doesn't count
const style_block = (text: string) =>
  (/<style[^>]*>(?<css>[\s\S]*?)<\/style>/.exec(text)?.groups?.css ?? ``).replaceAll(
    /\/\*[\s\S]*?\*\//g,
    ``,
  )

describe(`SVG focus outlines`, () => {
  test(`components with a focusable <svg> suppress its outline on pointer focus only`, () => {
    const checked: string[] = []
    const offenders = globSync(`src/lib/**/*.svelte`).filter((file) => {
      const text = readFileSync(file, `utf8`)
      // an <svg ...> opening tag (attribute values may contain `>` inside braces)
      const svg_tag = [...text.matchAll(/<svg\b(?:[^>{]|\{[^}]*\})*>/g)]
        .map(([tag]) => tag)
        // Composition passes its charts' tabindex through rest props
        .find((tag) => /\btabindex\b/.test(tag) || /composition\/\w+Chart\.svelte$/.test(file))
      if (!svg_tag) return false
      checked.push(file)
      // a standalone pointer-only rule on the svg itself (by tag or its static class)
      const svg_class = /\bclass="(?<name>[\w-]+)"/.exec(svg_tag)?.groups?.name
      const svg_sel = svg_class ? `svg|\\.${svg_class}` : `svg`
      const pointer_only_rule = new RegExp(
        `(?<=(?:^|[{};])\\s*)(?:${svg_sel}):not\\(:focus-visible\\)\\s*\\{\\s*outline:\\s*(?:none|0)\\b`,
      )
      return !pointer_only_rule.test(style_block(text))
    })
    // guards against the tag scan silently matching nothing
    expect(checked).toStrictEqual(
      expect.arrayContaining([
        `src/lib/plot/core/components/CartesianFrame.svelte`,
        `src/lib/composition/SegmentChart.svelte`,
      ]),
    )
    expect(offenders).toStrictEqual([])
  })

  test.each([
    [`src/lib/plot/core/components/CartesianFrame.svelte`, /--plot-focus-stroke/],
    [`src/lib/plot/sankey/Sankey.svelte`, /--sankey-focus-stroke/],
  ])(`%s swaps item outlines for a focus stroke`, (file, focus_var) => {
    const css = style_block(readFileSync(file, `utf8`))
    expect(css).toMatch(/:focus\)?\s*\{\s*outline:\s*none/)
    // the replacement highlight is keyboard-only and themable
    expect(css).toMatch(/:focus-visible/)
    expect(css).toMatch(focus_var)
  })
})
