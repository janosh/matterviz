import { expect, test, type Locator } from '@playwright/test'
import { goto_hydrated } from '../helpers.ts'

type RenderedLabel = {
  text: string
  corners: { x: number; y: number }[]
  aria_label: string | null
  left: number
  right: number
  top: number
  bottom: number
  // Furthest the label reaches outside its plot's <svg>, 0 when fully contained.
  spill: number
}

const rendered_labels = (axis: Locator): Promise<RenderedLabel[]> =>
  axis.locator(`.tick text`).evaluateAll((elements) =>
    elements.flatMap((element) => {
      if (!(element instanceof SVGTextElement)) throw new TypeError(`Expected SVG tick text`)
      const style = globalThis.getComputedStyle(element)
      const box = element.getBoundingClientRect()
      if (
        style.display === `none` ||
        style.visibility === `hidden` ||
        Number(style.opacity) === 0 ||
        box.width === 0 ||
        box.height === 0
      ) {
        return []
      }
      const svg = element.closest(`svg`)?.getBoundingClientRect()
      const bounds = element.getBBox()
      const transform = element.getScreenCTM()
      if (!transform) throw new Error(`Missing label transform`)
      return [
        {
          text: element.textContent ?? ``,
          corners: [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
          ].map(([offset_x, offset_y]) => {
            const point = new DOMPoint(
              bounds.x + offset_x * bounds.width,
              bounds.y + offset_y * bounds.height,
            ).matrixTransform(transform)
            return { x: point.x, y: point.y }
          }),
          aria_label: element.getAttribute(`aria-label`),
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
          spill: svg
            ? Math.max(
                0,
                svg.left - box.left,
                box.right - svg.right,
                svg.top - box.top,
                box.bottom - svg.bottom,
              )
            : 0,
        },
      ]
    }),
  )

const overlapping_pairs = (labels: readonly RenderedLabel[], tolerance = 0.5): string[] => {
  const pairs: string[] = []
  for (let first_idx = 0; first_idx < labels.length; first_idx++) {
    const first = labels[first_idx]
    for (let second_idx = first_idx + 1; second_idx < labels.length; second_idx++) {
      const second = labels[second_idx]
      // Screen-aligned boxes overlap at rotated corners even when the text does not.
      if (
        [first.corners, second.corners].every((corners) =>
          corners.every((point, idx) => {
            const next = corners[(idx + 1) % corners.length]
            const axis_x = point.y - next.y
            const axis_y = next.x - point.x
            const axis_length = Math.hypot(axis_x, axis_y)
            const [first_range, second_range] = [first, second].map((label) => {
              const projected = label.corners.map(
                (corner) => (corner.x * axis_x + corner.y * axis_y) / axis_length,
              )
              return [Math.min(...projected), Math.max(...projected)]
            })
            return (
              first_range[1] > second_range[0] + tolerance &&
              second_range[1] > first_range[0] + tolerance
            )
          }),
        )
      ) {
        pairs.push(`${first.text.trim()} <-> ${second.text.trim()}`)
      }
    }
  }
  return pairs
}

const layout_signature = (labels: readonly RenderedLabel[]) => {
  const first = labels[0]
  if (!first) return []
  return labels.map(({ text, left, right, top, bottom }) => [
    text,
    ...[right - left, bottom - top, left - first.left, top - first.top].map((value) =>
      Math.round(value * 10),
    ),
  ])
}

const stable_labels = async (axis: Locator): Promise<RenderedLabel[]> => {
  let previous_signature = ``
  let stable_samples = 0
  let latest: RenderedLabel[] = []
  await expect
    .poll(
      async () => {
        latest = await rendered_labels(axis)
        const signature = JSON.stringify(layout_signature(latest))
        stable_samples =
          latest.length > 0 && signature === previous_signature ? stable_samples + 1 : 0
        previous_signature = signature
        return stable_samples >= 2
      },
      { message: `tick layout never held still for three consecutive polls`, timeout: 15_000 },
    )
    .toBe(true)
  return latest
}

const assert_readable = (labels: readonly RenderedLabel[]): void => {
  // The demo pins min_visible_ticks to 3, so anything fewer means thinning overshot.
  expect(labels.length).toBeGreaterThanOrEqual(3)
  for (const { text, aria_label, spill } of labels) {
    const visible_text = text.replaceAll(/[\s\u200B-\u200D\u2060]/gu, ``)
    expect(visible_text).not.toBe(``)
    expect(visible_text).not.toMatch(/^…+$/u)
    // Missing aria-labels yield undefined, which `not.toBe('')` would accept.
    expect(aria_label?.trim(), `aria-label for ${visible_text}`).toBeTruthy()
    expect(spill, `${visible_text} spills outside the plot`).toBeLessThanOrEqual(0.5)
  }
}

const assert_readable_non_overlapping = (labels: readonly RenderedLabel[]): void => {
  assert_readable(labels)
  expect(overlapping_pairs(labels)).toEqual([])
}

test(`adaptive demo stays readable after fonts and narrow/wide resizes`, async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 900 })
  // A throw inside the tick-layout $derived aborts Svelte's update mid-flight, leaving some ticks
  // showing values from the previous render rather than failing loudly, so treat errors as fatal.
  const page_errors: string[] = []
  const assert_no_page_errors = () => expect(page_errors).toEqual([])
  page.on(`pageerror`, (error) => page_errors.push(error.message))
  await page.goto(`/plot/bar-plot`, { waitUntil: `domcontentloaded` })

  await page
    .locator(`#adaptive-tick-strategies-under-pressure ~ .code-example`)
    .first()
    .scrollIntoViewIfNeeded()
  const demo = page.locator(`[data-testid="adaptive-tick-demo"]`)
  await demo.scrollIntoViewIfNeeded()
  await expect(demo.locator(`.bar-plot`)).toBeVisible()
  const width_slider = demo.locator(`input[type="range"]`)
  const x_axis = demo.locator(`.bar-plot g.x-axis`)
  // Wait for Svelte to attach the slider handler, otherwise only the DOM input moves. Bail on the
  // first error instead of polling to the timeout, which would blame the missing tick element.
  const tick_labels = x_axis.locator(`.tick text`)
  // assert_no_page_errors throws out of expect.poll at once rather than being retried
  await expect
    .poll(
      () => {
        assert_no_page_errors()
        return tick_labels.count()
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0)
  await expect(tick_labels.first()).toBeVisible()
  await page.evaluate(async () => void (await document.fonts.ready))

  const set_chart_width = async (width: number): Promise<RenderedLabel[]> => {
    await width_slider.fill(String(width))
    return stable_labels(x_axis)
  }

  // Exercise the minimum, feasible geometry, slider maximum, then hysteresis.
  assert_readable(await set_chart_width(280))
  const narrow_labels = await set_chart_width(740)
  assert_readable_non_overlapping(narrow_labels)
  assert_readable_non_overlapping(await set_chart_width(900))

  expect(layout_signature(await set_chart_width(740))).toEqual(layout_signature(narrow_labels))

  assert_no_page_errors()
})

// A chart's default height only applies when nothing else sizes it: an explicit height
// (smaller or larger than the default) wins, where a min-height floor used to override it
// (the binary phase diagram's default is 6:5 of the 600px wrapper's width)
for (const [route, selector, default_height] of [
  [`/test/scatter-plot`, `.scatter`, 350],
  [`/test/histogram`, `.histogram`, 300],
  [`/test/sunburst`, `.sunburst`, 300],
  [`/test/scatter-plot-3d`, `.scatter-3d`, 400],
  [`/test/trajectory`, `.trajectory`, 500],
  [`/phase-diagram`, `div.binary-phase-diagram`, 500],
] as const) {
  test(`${selector} on ${route}: explicit heights beat the ${default_height}px default`, async ({
    page,
  }) => {
    await goto_hydrated(page, route)
    const chart = page.locator(selector).first()
    await expect(chart).toBeVisible()
    const heights = await chart.evaluate(async (element: HTMLElement) => {
      // the box's height, and how much of it its in-flow content fills: a flex column under an
      // intrinsic height left the svg (or the trajectory's viewer row) at 0-150px. Two frames
      // let a chart that draws at its measured size (the phase diagram's svg) catch up.
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const measure = async (height: string) => {
        element.style.height = height
        await frame()
        await frame()
        const box = element.getBoundingClientRect().height
        const filled = [...element.children]
          .filter((child) => getComputedStyle(child).position !== `absolute`)
          .reduce((sum, child) => sum + child.getBoundingClientRect().height, 0)
        return [Math.round(box), Math.round(filled)]
      }
      // an auto height in a block wrapper falls back to the intrinsic default
      const wrapper = document.createElement(`div`)
      wrapper.style.width = `600px`
      element.before(wrapper)
      wrapper.append(element)
      const sizes = [await measure(`auto`), await measure(`120px`), await measure(`640px`)]
      wrapper.before(element)
      wrapper.remove()
      return sizes
    })
    expect(heights).toEqual([
      [default_height, default_height],
      [120, 120],
      [640, 640],
    ])
  })
}
