import { COLOR_THEMES } from '#lib/theme/index.ts'
import { expect } from '@playwright/test'
import { rgb } from 'd3-color'
import { test_without_errors as test } from './helpers.ts'

// Chips dragged with the mouse, never with dispatched DragEvents: those keep whatever data they
// are given and need no draggable source, while Chrome drops a relative text/uri-list from a
// native drag, so every viewer can refuse every chip with all synthetic drops passing.
// One page per way of consuming a chip. `loaded` shows `text` (default: the chip's name) once
// the drop went through.
for (const { reads, path, name, zone, loaded, text = name } of [
  {
    reads: `the viewer fetches its URL`,
    path: `/`,
    name: `Cu-FCC.json`,
    zone: `.structure-pair > :first-child .structure`,
    loaded: `.structure-pair > :first-child h3`,
  },
  {
    reads: `a zone without a CSS position fetches its URL`,
    path: `/structure/wulff`,
    name: `ω-Ti (hexagonal)`,
    zone: `section`,
    loaded: `main`,
    text: `families from the dropped file`,
  },
  {
    reads: `the page claims its fixture: URL`,
    path: `/spectral/phonon-mode-explorer`,
    name: `α-quartz`,
    zone: `.explorer-shell`,
    loaded: `.file-item.active`,
  },
  {
    reads: `the page looks up its plain text`,
    path: `/phase-diagram/ternary`,
    name: `Cu-Zn-O`,
    zone: `.ternary-phase-diagram`,
    loaded: `.file-item.active`,
  },
]) {
  test(`a chip dragged by its name loads on ${path}: ${reads}`, async ({ page }) => {
    test.slow()
    // tall enough to hold the chip and its drop zone on screen together
    await page.setViewportSize({ width: 1280, height: 2000 })
    await page.goto(path, { waitUntil: `commit` })
    const target = page.locator(`${zone}[data-file-drop-zone]`) // set on hydration
    const grip = page.locator(`.file-item`, { hasText: name }).locator(`.file-name`)
    await expect(target).toBeVisible()
    await grip.scrollIntoViewIfNeeded()
    await expect(target).toBeInViewport()
    await expect(page.locator(loaded)).not.toContainText(text)

    await grip.hover()
    await page.mouse.down()
    await target.hover({ position: { x: 200, y: 60 } })
    // in flight, the zone carries the drop label and is what anchors it
    const label = await target.evaluate((el) => ({
      content: getComputedStyle(el, `::after`).content,
      anchored: getComputedStyle(el).position !== `static`,
    }))
    expect(label).toEqual({ content: `"Drop here"`, anchored: true })
    await page.mouse.up()
    await expect(page.locator(loaded)).toContainText(text)
    await expect(page.locator(`html`)).not.toHaveAttribute(`data-file-dragging`)
  })
}

// the label paints the page color on the accent, which white text fell short on in dark themes
test(`the drop label is readable in every theme`, async ({ page }) => {
  await page.goto(`/structure/wulff`, { waitUntil: `commit` })
  const zone = page.locator(`section[data-file-drop-zone]`)
  await expect(zone).toBeVisible()
  await page
    .locator(`html`)
    .evaluate((html) => html.toggleAttribute(`data-file-dragging`, true))
  const luminance = (color: string) => {
    const { r: red, g: green, b: blue } = rgb(color)
    const [lin_r, lin_g, lin_b] = [red, green, blue].map((channel) => {
      const fraction = channel / 255
      return fraction <= 0.04045 ? fraction / 12.92 : ((fraction + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * lin_r + 0.7152 * lin_g + 0.0722 * lin_b
  }
  for (const theme of Object.keys(COLOR_THEMES)) {
    await page.locator(`.theme-control`).selectOption(theme)
    await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, theme)
    const [text, fill] = await zone.evaluate((node) => {
      const { color, backgroundColor } = getComputedStyle(node, `::after`)
      return [color, backgroundColor]
    })
    const [dark, light] = [luminance(text), luminance(fill)].toSorted(
      (lum_a, lum_b) => lum_a - lum_b,
    )
    expect((light + 0.05) / (dark + 0.05), `${theme}: ${text} on ${fill}`).toBeGreaterThan(4.5)
  }
})
