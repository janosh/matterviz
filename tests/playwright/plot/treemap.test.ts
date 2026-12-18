import { expect, test } from '@playwright/test'
import { wait_for_stable_bbox } from '../helpers.ts'

for (const [width, theme] of [
  [390, `light`],
  [1300, `dark`],
] as const) {
  test(`coverage labels fit their cells and color bar stays legible at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript((mode) => localStorage.setItem(`matterviz-theme`, mode), theme)
    await page.goto(`/plot/treemap#compare-coverage`)
    const plot = page.locator(`#coverage-change`)
    await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, theme)
    await expect(plot.locator(`.cells rect`)).toHaveCount(4)
    await plot.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    await wait_for_stable_bbox(plot)
    const labels = plot.locator(`.cell-label:not(.halo)`)
    await expect(labels).toHaveCount(4)
    await expect(plot.locator(`.label-detail`).first()).toContainText(`+10 pp · 300 LOC`)
    await expect(plot.locator(`.cell-label[transform^="rotate"]`).first()).toBeVisible()
    if (width === 390)
      await expect(labels.nth(1).locator(`tspan:not(.label-detail)`).nth(1)).toBeVisible()
    // Measure rendered glyph boxes after SVG rotation, independently of canvas estimates.
    const overflow = await labels.evaluateAll((nodes) =>
      nodes.flatMap((label) => {
        const idx = label.getAttribute(`data-treemap-node-idx`)
        const cell = label
          .closest(`svg`)
          ?.querySelector(`.cells rect[data-treemap-node-idx="${idx}"]`)
        if (!cell) throw new Error(`Missing cell ${idx}`)
        const box = cell.getBoundingClientRect()
        return [...label.querySelectorAll(`tspan`)]
          .filter((line) => {
            const { left, top, right, bottom } = line.getBoundingClientRect()
            return left < box.left || top < box.top || right > box.right || bottom > box.bottom
          })
          .map((line) => line.textContent)
      }),
    )
    expect(overflow).toEqual([])

    const ticks = plot.locator(`.colorbar .tick-label`)
    await expect(ticks.first()).toHaveCSS(`font-weight`, `400`)
    const contrast = await plot
      .locator(`.colorbar .label, .colorbar .tick-label`)
      .evaluateAll((nodes) => {
        const luminance = (color: string) => {
          const channels = color.match(/\d+/g)?.map((part) => {
            const value = Number(part) / 255
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
          })
          if (!channels) throw new Error(`Expected RGB color, got ${color}`)
          return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
        }
        return nodes.map((node) => {
          let host = node
          while (
            host.parentElement &&
            getComputedStyle(host).backgroundColor === `rgba(0, 0, 0, 0)`
          )
            host = host.parentElement
          const bg = luminance(getComputedStyle(host).backgroundColor)
          const fg = luminance(getComputedStyle(node).color)
          return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)
        })
      })
    expect(Math.min(...contrast)).toBeGreaterThanOrEqual(4.5)
  })
}
