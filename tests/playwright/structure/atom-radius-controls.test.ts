import { expect, type Locator, test } from '@playwright/test'
import {
  canvas_screenshot,
  goto_structure_test,
  set_input_value,
  structure_canvas,
  expect_canvas_changed,
  webgl_on_ci_for_tagged,
} from '../helpers.ts'

webgl_on_ci_for_tagged()

// dispatchEvent('contextmenu') instead of mouse right-click for better CI stability
// (avoids potential browser context menu interference in headless environments)
const open_remap_dropdown = async (item: Locator) => {
  await item.locator(`label`).dispatchEvent(`contextmenu`)
  const dropdown = item.locator(`.remap-dropdown`)
  await expect(dropdown).toBeVisible()
  return dropdown
}

test.describe(`Atom Radius Controls`, { tag: `@webgl` }, () => {
  test(`element and site radius controls show reset, repaint and restore`, async ({
    page,
  }) => {
    await goto_structure_test(page)
    const legend = page.locator(`#test-structure .atom-legend`)
    await expect(legend.locator(`.legend-item`).first()).toBeVisible()

    await test.step(`element radius: change shows reset, affects canvas, reset restores`, async () => {
      const canvas = structure_canvas(page)
      const item = legend.locator(`.legend-item`).first()
      // Both screenshots exclude the dropdown so closing it cannot count as a radius change.
      await page.mouse.click(10, 10)
      const initial = await canvas_screenshot(canvas)
      const dropdown = await open_remap_dropdown(item)
      const radius_input = dropdown.locator(`.radius-control input[type="number"]`)
      const reset_btn = dropdown.locator(`.radius-control .reset-btn`)
      await expect(dropdown.locator(`.radius-control .unit`)).toContainText(`Å`)
      await expect(reset_btn).toHaveCount(0)
      const initial_value = await radius_input.inputValue()

      const new_value = Number(initial_value) < 1 ? `1.5` : `0.5`
      // radius propagates to the rendering once the dropdown closes
      await set_input_value(radius_input, new_value)
      await expect(reset_btn).toBeVisible()
      await expect(radius_input).toHaveValue(new_value)
      await page.mouse.click(10, 10)
      await expect(dropdown).not.toBeVisible()
      await expect_canvas_changed(canvas, initial)
      const changed = await canvas_screenshot(canvas)

      await open_remap_dropdown(item)
      await expect(radius_input).toHaveValue(new_value)

      await reset_btn.click()
      await expect(radius_input).toHaveValue(initial_value)
      await expect(reset_btn).toHaveCount(0)
      await page.mouse.click(10, 10)
      await expect(dropdown).not.toBeVisible()
      await expect_canvas_changed(canvas, changed)
    })

    await test.step(`site radius: control appears on single selection in edit-atoms mode`, async () => {
      const site_control = legend.locator(`.site-radius-control`)
      await expect(site_control).toHaveCount(0)

      // site-radius-control only surfaces in edit-atoms mode (Structure gates
      // atom_legend_selected_sites behind measure_mode === `edit-atoms`)
      await page.locator(`[data-testid="btn-set-edit-atoms"]`).click()
      await page.locator(`[data-testid="btn-select-site-0"]`).click()
      await expect(site_control).toBeVisible()
      await expect(site_control.locator(`.unit`)).toContainText(`Å`)
      await expect(site_control.locator(`.site-label`)).toBeVisible()

      const radius_input = site_control.locator(`input[type="number"]`)
      const reset_btn = site_control.locator(`.reset-btn`)
      const initial_value = await radius_input.inputValue()
      await expect(reset_btn).toHaveCount(0)

      await set_input_value(radius_input, `0.5`)
      await expect(reset_btn).toBeVisible()
      await reset_btn.click()
      await expect(radius_input).toHaveValue(initial_value)
      await expect(reset_btn).toHaveCount(0)
    })
  })
})
