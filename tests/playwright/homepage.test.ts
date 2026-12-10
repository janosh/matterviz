import { expect } from '@playwright/test'
import { test_without_errors as test } from './helpers.ts'

test(`landing page hydrates with correctly sized icons and defers offscreen demos`, async ({
  page,
}) => {
  test.slow()
  await page.goto(`/`, { waitUntil: `commit` })
  // by text, not title: the tooltip attachment strips the server-rendered `title` on hydration
  const npm_icon = page
    .locator(`code`, { hasText: `npm install matterviz` })
    .locator(`a[href="https://www.npmjs.com/package/matterviz"] svg`)
  await expect(npm_icon).toBeVisible()

  const icon_to_font_ratio = await npm_icon.evaluate((svg) => {
    const code = svg.closest(`code`)
    if (!code) throw new Error(`NPM icon is not inside the install command`)
    const font_px = Number(getComputedStyle(code).fontSize.replace(`px`, ``))
    return svg.getBoundingClientRect().height / font_px
  })
  expect(icon_to_font_ratio).toBeLessThanOrEqual(1.1)

  // Navigation must hydrate before the expensive demos and datasets farther down the page.
  await expect
    .poll(async () => {
      await page.getByRole(`button`, { name: `Open search`, exact: true }).click()
      return page.getByRole(`dialog`, { name: `Search the MatterViz site` }).isVisible()
    })
    .toBe(true)
  await page.keyboard.press(`Escape`)
  await expect(page.locator(`.structure canvas`)).toHaveCount(2)
  // this page scrolls, yet no scrollbar takes layout width: headed (CI) and headless (local)
  // runs lay out alike (see --hide-scrollbars in playwright.config.ts)
  const { scrolls, gutter } = await page.evaluate(() => {
    const { scrollHeight, clientHeight, clientWidth } = document.documentElement
    return { scrolls: scrollHeight > clientHeight, gutter: innerWidth - clientWidth }
  })
  expect({ scrolls, gutter }).toEqual({ scrolls: true, gutter: 0 })
  await expect(
    page.locator(`.trajectory, .fermi-surface, .hull-grid, .periodic-table`),
  ).toHaveCount(0)
})

// A plot in the table inset sits inside the table, so the tint that makes a standalone plot
// read as its own panel shows up as a stray grey box, and full-size axis labels dwarf a plot
// that small. Asserted on the inset, which hands both to whatever it holds: putting a plot in
// there means picking a heatmap from a dropdown.
test(`periodic table inset neutralises the plot panel tint and shrinks its labels`, async ({
  page,
}) => {
  test.slow()
  await page.goto(`/`, { waitUntil: `commit` })
  await page
    .getByRole(`region`, { name: `Periodic table`, exact: true })
    .scrollIntoViewIfNeeded()

  const inset = page.locator(`.table-inset`).first()
  await expect(inset).toBeVisible()
  await expect(inset).toHaveCSS(`--plot-bg`, `transparent`)
  // axis titles take this directly, tick labels 0.8em of it
  await expect(inset).toHaveCSS(`--scatter-font-size`, `12px`)
  await expect(inset).toHaveCSS(`--scatter-fullscreen-font-size`, `16px`)

  // The anchor exists before loading and remains unique after the demo mounts.
  const heatmap_heading = page.getByRole(`heading`, {
    name: `Multi-value Heatmap`,
    exact: true,
  })
  await page.goto(`/#2-fold-split-diagonal`, { waitUntil: `commit` })
  await expect(
    page
      .getByRole(`region`, { name: `Multi-value heatmap`, exact: true })
      .locator(`.periodic-table`),
  ).toBeVisible()
  await expect(heatmap_heading).toHaveCount(1)
  await expect(
    page.getByRole(`heading`, { name: `2-fold Split (Diagonal)`, exact: true }),
  ).toHaveCount(1)
})

// The element pages' palette entries load with the element dataset when the palette first
// opens, keeping that dataset off the many demo pages that never need it
test(`search palette lists element pages after opening`, async ({ page }) => {
  // the Pagefind index comes from `build:site`, not the build the tests run against
  await page.route(`**/pagefind/pagefind.js`, (route) =>
    route.fulfill({
      contentType: `text/javascript`,
      body: `export const search = async () => ({ results: [] })`,
    }),
  )
  await page.goto(`/plot`, { waitUntil: `domcontentloaded` })
  await expect
    .poll(async () => {
      await page.getByRole(`button`, { name: `Open search`, exact: true }).click()
      return page.getByRole(`dialog`, { name: `Search the MatterViz site` }).isVisible()
    })
    .toBe(true)
  await page.keyboard.type(`/hydrogen`)
  const option = page.getByRole(`option`, { name: `/hydrogen Open page`, exact: true })
  await expect(option).toBeVisible()
  await option.click()
  await expect(page).toHaveURL(/\/hydrogen$/, { timeout: 15_000 }) // first dev compile
})
