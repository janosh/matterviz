import { expect, test } from '@playwright/test'
import { goto_hydrated } from '../helpers.ts'

// Rendering, layout, styles and marker shapes are covered by tests/vitest/plot/PlotLegend.test.ts;
// this only checks the click/double-click callbacks fire through a real browser event pipeline.
test(`legend items report single clicks via on_toggle and double clicks via on_double_click`, async ({
  page,
}) => {
  await goto_hydrated(page, `/test/plot-legend`)
  const legend_items = page.locator(`#main-legend .legend-item`)
  const last_toggled = page.locator(`[data-testid="last-toggled"]`)
  const last_isolated = page.locator(`[data-testid="last-isolated"]`)
  await expect(legend_items).toHaveCount(5)
  await expect(legend_items.nth(0)).toHaveAttribute(`aria-pressed`, `true`)

  await legend_items.nth(0).click()
  await expect(legend_items.nth(0)).toHaveAttribute(`aria-pressed`, `false`)
  await expect(last_toggled).toHaveText(`Last Toggled Index: 0`)
  await legend_items.nth(0).click()
  await expect(legend_items.nth(0)).toHaveAttribute(`aria-pressed`, `true`)

  await legend_items.nth(1).dblclick()
  await expect(last_isolated).toHaveText(`Last Isolated Index: 1`)
  await expect(last_toggled).toHaveText(`Last Toggled Index: null`)
})

test(`folded-away hidden items leave no gap between the shown ones`, async ({ page }) => {
  await goto_hydrated(page, `/test/plot-legend`)
  const legend_items = page.locator(`#main-legend .legend-item`)
  for (const idx of [0, 1, 2, 3]) {
    const item = legend_items.nth(idx)
    if ((await item.getAttribute(`aria-pressed`)) === `true`) await item.click()
  }
  await page.mouse.move(0, 0)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(page.locator(`#main-legend .legend-item.tucked`)).toHaveCount(3)
  const gap = async () => {
    const [hint, last] = await Promise.all(
      [0, 4].map((idx) => legend_items.nth(idx).boundingBox()),
    )
    return (last?.y ?? NaN) - (hint?.y ?? NaN) - (hint?.height ?? NaN)
  }
  await expect.poll(gap).toBeCloseTo(1, 1)
})
