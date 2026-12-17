import { expect } from '@playwright/test'
import {
  drop_file,
  expect_canvas_changed_by,
  expect_centered,
  require_bbox,
  test_without_errors as test,
  wait_for_canvas_rendered,
} from './helpers.ts'

for (const [path, selector] of [
  [`/structure`, `.structure canvas`],
  [`/plot/scatter-plot`, `.scatter`],
  [`/spectral/bands-and-dos`, `.bands-and-dos`],
] as const) {
  test(`${path} loads examples on demand and retains them when scrolling away`, async ({
    page,
  }) => {
    await page.goto(path)
    const examples = page.locator(`.code-example`)
    await expect(examples.first().locator(selector).first()).toBeVisible()
    const last = examples.last()
    await expect(last.locator(`.lazy-mount > .placeholder`)).toHaveCount(1)
    await expect(last.locator(`pre code`)).not.toBeEmpty()
    await last.scrollIntoViewIfNeeded()
    await expect(last.locator(selector).first()).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(last.locator(selector).first()).toBeAttached()
    await expect(last.locator(`.lazy-mount > .placeholder`)).toHaveCount(0)
  })
}

test(`deep links load their demo and preserve a changed control`, async ({ page }) => {
  await page.goto(`/plot/scatter-plot#basic-plot-with-multiple-display-modes`)
  const first = page.locator(`.code-example`).first()
  const display_mode = first.getByLabel(`Display Mode:`)
  await display_mode.selectOption(`points`)
  await page.locator(`.code-example`).last().scrollIntoViewIfNeeded()
  await first.scrollIntoViewIfNeeded()
  await expect(display_mode).toHaveValue(`points`)

  await page.goto(`/convex-hull#temperature-dependent-free-energies`)
  const temperature = page
    .locator(`.temp-grid`)
    .getByRole(`spinbutton`, {
      name: `Temperature (Kelvin)`,
    })
    .first()
  await expect(temperature).toBeVisible()
  await temperature.fill(`900`)
  await temperature.press(`Enter`)
  await expect(temperature).toHaveValue(`900`)
  await expect(page.locator(`.quinary-stats-controls`)).toBeAttached()
  await expect(
    page.getByRole(`region`, { name: `Quinary statistics` }).locator(`.placeholder`),
  ).toHaveCount(1)
})

test(`tensor demo shares shell settings, auto scales each dataset and remembers manual scale`, async ({
  page,
}) => {
  // Measure the settled toolbar. Scrolling during its opening slide shifts the controls.
  await page.emulateMedia({ reducedMotion: `reduce` })
  await page.goto(`/structure/tensors`)
  const controls = page.locator(`.tensor-controls`)
  const auto = controls.getByRole(`checkbox`, { name: `Auto scale` })
  const scale = controls.getByRole(`slider`, { name: `Manual scale` })
  // The toolbar moves during viewport reflow. Measure it and its controls in one frame.
  const scale_layout = () =>
    controls
      .or(auto)
      .or(scale)
      .evaluateAll((fields) => {
        const [bar, toggle, slider] = fields.map((field) => {
          const box = field.getBoundingClientRect()
          return { x: box.x, y: box.y, width: box.width, height: box.height }
        })
        return { toggle, slider, offset: [toggle.x - bar.x, toggle.y - bar.y] }
      })
  const canvas = page.locator(`.code-example .structure canvas`).first()
  await wait_for_canvas_rendered(canvas)
  const examples = controls.getByRole(`button`, { name: /Choose structure/ })
  const settings = controls.getByRole(`button`, { name: `Tensor settings` })
  const structures = controls.getByRole(`group`, { name: `Structure` })
  const tensor = controls.getByRole(`combobox`, { name: `Tensor`, exact: true })
  const { height } = await require_bbox(tensor)
  expect(height).toBeLessThanOrEqual(24)
  for (const button of [examples, settings])
    expect((await require_bbox(button)).height).toBe(height)
  await expect(examples).toContainText(`Sulfur dioxide`)
  await expect(examples).toHaveAttribute(`aria-expanded`, `false`)
  await expect(settings).toHaveAttribute(`aria-expanded`, `false`)
  await expect(structures).toBeHidden()
  await expect(auto).toBeHidden()
  await examples.press(`Enter`)
  await expect(examples).toHaveAttribute(`aria-expanded`, `true`)
  const current = structures.locator(`[aria-current=true]`)
  await expect(current).toContainText(`Sulfur dioxide`)
  await tensor.selectOption(``)
  await expect(settings).toBeHidden()
  await tensor.selectOption(`shielding`)
  await settings.press(`Space`)
  await expect(settings).toHaveAttribute(`aria-expanded`, `true`)
  await expect(controls.getByRole(`checkbox`).last()).toHaveAccessibleName(`Auto scale`)
  await expect(auto).toBeChecked()
  await expect(scale).toHaveCount(0)
  for (const name of [`Sulfur dioxide`, `Formaldehyde`, `Rutile`]) {
    await structures.getByRole(`button`, { name }).click()
    await expect(current).toContainText(name)
    await expect(examples).toContainText(name)
    await wait_for_canvas_rendered(canvas)
    for (const key of [`electric_field_gradient`, `polarizability`, `shielding`]) {
      await expect_canvas_changed_by(canvas, () => tensor.selectOption(key))
      await expect(auto).toBeChecked()
    }
  }
  const opacity = controls.getByRole(`slider`, { name: `Tensor opacity` })
  const oxygen = controls.getByLabel(`O tensor color`)
  const titanium = controls.getByLabel(`Ti tensor color`)
  await expect_canvas_changed_by(canvas, () => oxygen.fill(`#aa44bb`))
  await expect(titanium).not.toHaveValue(`#aa44bb`)
  await expect_canvas_changed_by(canvas, () => opacity.fill(`0`))
  await expect_canvas_changed_by(canvas, () => opacity.fill(`0.4`))
  await settings.click()
  await expect(opacity).toBeHidden()
  await canvas.hover()
  await page.locator(`.code-example .structure-controls-toggle`).first().click()
  const pane = page.locator(`.code-example .controls-pane`).first()
  await expect(pane.getByLabel(`O tensor color`)).toHaveValue(`#aa44bb`)
  const pane_opacity = pane.locator(`[data-key="tensor_opacity"] input[type="range"]`)
  await expect(pane_opacity).toHaveValue(`0.4`)
  await pane_opacity.fill(`0.25`)
  await pane.getByLabel(`Tensor color`, { exact: true }).fill(`#112233`)
  const typed = pane.locator(`[data-key="tensor_scale"] input`)
  await typed.fill(`0.5678`)
  await typed.press(`Tab`)
  await pane.locator(`[data-key="show_atoms"] input`).uncheck()
  await page.keyboard.press(`Escape`)
  await controls.getByRole(`button`, { name: `Show atoms & tensors` }).click()
  await settings.click()
  await expect(opacity).toHaveValue(`0.25`)
  await expect(oxygen).toHaveValue(`#112233`)
  await expect(titanium).toHaveValue(`#112233`)
  // A typed value beyond the preset range must not be clamped or snapped.
  await expect(scale).toHaveValue(`0.5678`)
  await auto.check()
  await auto.uncheck()
  await expect(scale).toHaveValue(`0.5678`)
  await scale.press(`Home`)
  await expect(scale).toHaveValue(String(0.5678 / 4))
  await scale.press(`End`)
  await expect(scale).toHaveValue(String(0.5678 * 2))
  await scale.fill(`0.17`)
  await structures.getByRole(`button`, { name: `Sulfur dioxide` }).press(`Enter`)
  await expect(current).toContainText(`Sulfur dioxide`)
  await expect(titanium).toHaveCount(0)
  await tensor.selectOption(`electric_field_gradient`)
  await examples.click()
  await settings.click()
  await expect(structures).toBeHidden()
  await expect(scale).toBeHidden()
  await settings.click()
  await expect(scale).toHaveValue(`0.17`)
  for (const width of [390, 1180]) {
    await page.setViewportSize({ width, height: 900 })
    await auto.scrollIntoViewIfNeeded()
    expect((await require_bbox(canvas)).height).toBeGreaterThan(400)
    const { toggle, slider, offset } = await scale_layout()
    expect_centered(toggle, slider, `y`)
    expect(toggle.x + toggle.width).toBeLessThan(slider.x)
    await auto.check()
    await expect(scale).toHaveCount(0)
    await expect(controls).not.toContainText(`Å per unit`)
    expect((await scale_layout()).offset).toEqual(offset)
    await auto.uncheck()
    await expect(scale).toHaveValue(`0.17`)
    expect((await scale_layout()).offset).toEqual(offset)
  }
})

test(`tensor calculations, overlays and dropped NMR files share the visible structure`, async ({
  page,
}) => {
  await page.goto(`/structure/tensors`)
  const controls = page.locator(`.tensor-controls`)
  const structures = controls.getByRole(`group`, { name: `Structure` })
  const examples = controls.getByRole(`button`, { name: /Choose structure/ })
  const settings = controls.getByRole(`button`, { name: `Tensor settings` })
  const tensor = controls.getByRole(`combobox`, { name: `Tensor`, exact: true })
  const viewer = page.locator(`.code-example .structure`).first()
  await examples.click()
  const filters = structures.getByRole(`group`, { name: `Filter files` })
  const entries = structures.locator(`.file-name`)
  await filters.getByRole(`button`, { name: `SYNTHETIC` }).click()
  await expect(entries).toHaveText([/Sulfur dioxide/, /Formaldehyde/, /Rutile/])
  for (const [format, label, key] of [
    [`OUTCAR`, `Hydromagnesite`, `chemical_shift_valence`],
    [`MAGRES`, `Alanine`, `shielding`],
    [`EXTXYZ`, `Hexagonal boron nitride`, `electric_field_gradient`],
    [`ORCA`, `Methyl`, `hyperfine`],
    [`JSON`, `Zinc oxide`, `electric_field_gradient`],
  ]) {
    await filters.getByRole(`button`, { name: format, exact: true }).click()
    await expect(entries).toHaveCount(2)
    await structures.getByRole(`button`, { name: label }).click()
    await expect(tensor).toHaveValue(key)
  }
  await filters.getByRole(`button`, { name: `Clear file filter` }).click()
  await expect(entries).toHaveCount(13)
  const factors = viewer.locator(`.atom-legend .tensor-scales`)
  const hydrogen = controls.getByLabel(`H tensor scale multiplier`)
  await structures.getByRole(`button`, { name: /Ethanol/ }).click()
  await expect(tensor.locator(`option`)).toHaveCount(5)
  // Carry the active EFG over from ZnO and use ethanol's own EFG multipliers.
  await expect(tensor).toHaveValue(`electric_field_gradient`)
  await expect(factors).toContainText(`H ×3`)
  await expect(factors).toContainText(`C ×9`)
  await tensor.selectOption(`shielding`)
  await expect(factors).toContainText(`H ×6`)
  await settings.click()
  await hydrogen.fill(`3.5`)
  await hydrogen.press(`Tab`)
  await expect(factors).toContainText(`H ×3.5`)
  const auto = controls.getByLabel(`Auto scale`)
  const scale = controls.getByLabel(`Manual scale`)
  await auto.uncheck()
  await scale.press(`Home`)
  const manual = await scale.inputValue()
  const anisotropy = controls.getByLabel(`Anisotropy only`)
  await anisotropy.check()
  await expect(scale).toHaveValue(manual)
  await anisotropy.uncheck()
  await tensor.selectOption(`electric_field_gradient`)
  await expect(auto).toBeChecked()
  await expect(hydrogen).toHaveValue(`3`)
  await tensor.selectOption(`shielding`)
  await expect(hydrogen).toHaveValue(`3.5`)
  await expect(scale).toHaveValue(manual)
  await tensor.selectOption(`electric_field_gradient`)
  await structures.getByRole(`button`, { name: /Alanine/ }).click()
  await expect(tensor.locator(`option`)).toHaveCount(3)
  await expect(tensor).toHaveValue(`electric_field_gradient`)
  await expect(factors).toContainText(`C ×2`)
  await expect(hydrogen).toHaveValue(`1`)
  await tensor.selectOption(`shielding`)
  await expect(controls.getByLabel(`Axis order`)).toHaveValue(`haeberlen`)
  await expect(controls.getByLabel(`EFG display`)).toHaveCount(0)
  await controls.getByLabel(`Principal axes`).check()
  await expect(controls.getByLabel(`Axis colors`)).toHaveValue(`rgb`)
  await controls.getByLabel(`Axis colors`).selectOption(`sign`)
  await expect(hydrogen).toHaveValue(`6`)
  await expect(auto).toBeChecked()
  const canvas = viewer.locator(`canvas`).first()
  await wait_for_canvas_rendered(canvas)
  await expect_canvas_changed_by(canvas, () =>
    controls.getByLabel(`Add tensor overlay`).selectOption(`electric_field_gradient`),
  )
  await settings.click()
  await expect(settings).toContainText(`+1`)
  await expect(settings).toHaveAccessibleDescription(`Showing 2 tensor layers`)
  await expect(factors).toContainText(`Magnetic shielding`)
  await settings.click()
  await controls.getByRole(`button`, { name: `Edit Electric field gradient overlay` }).click()
  await expect(controls.getByLabel(`Axis order`)).toHaveValue(`nqr`)
  await controls.getByLabel(`Tensor label`).selectOption(`span`)
  const first_label = viewer.locator(`.atom-label`).first()
  await expect(first_label).toContainText(`a.u.`)
  await controls.getByLabel(`EFG display`).selectOption(`V/Å²`)
  await expect(first_label).toContainText(`V/Å²`)
  const oxygen_isotope = controls.getByLabel(`O isotope`)
  await oxygen_isotope.selectOption(`17`)
  await controls.getByLabel(`Tensor label`).selectOption(`coupling`)
  await expect(first_label).toContainText(`MHz`)
  await oxygen_isotope.selectOption(``)
  await expect(first_label).toHaveCount(0)
  const oxygen_scale = controls.getByLabel(`O tensor scale multiplier`)
  await oxygen_scale.fill(`2`)
  await oxygen_scale.press(`Tab`)
  await expect(factors).toContainText(`Electric field gradient · C ×2 · O ×2`)
  await controls.getByLabel(`Show O tensors`).uncheck()
  await expect(factors).not.toContainText(`O ×2`)
  await expect(oxygen_scale).toBeDisabled()
  await controls.getByRole(`button`, { name: `Remove Magnetic shielding overlay` }).click()
  await expect(factors).toHaveText(`Tensor scale · C ×2`)
  await controls.getByLabel(`Show C tensors`).uncheck()
  await expect(factors).toHaveCount(0)
  await controls.getByLabel(`Add tensor overlay`).selectOption(`shielding`)
  await expect(factors).toContainText(`H ×6`)
  await structures.getByRole(`button`, { name: /Muon hyperfine/ }).click()
  await expect(tensor).toHaveValue(`hyperfine`)
  const normalized = controls.getByLabel(`Normalize per site`)
  await expect(normalized).toBeChecked()
  await expect(factors).toContainText(`Normalized per site`)
  await expect(hydrogen).toHaveCount(0)
  await expect(auto).toHaveCount(0)
  await wait_for_canvas_rendered(canvas)
  await expect_canvas_changed_by(canvas, () => normalized.uncheck())
  await expect(factors).toHaveCount(0)
  await expect(hydrogen).toBeEnabled()
  await expect(auto).toBeChecked()
  await structures.getByRole(`button`, { name: /Stishovite/ }).click()
  await expect(tensor).toHaveValue(`electric_field_gradient`)
  await expect(controls.getByLabel(`Si tensor scale multiplier`)).toHaveValue(`5`)
  const vasp = structures.getByRole(`button`, { name: /Calcium aluminosilicate/ })
  const orca = structures.getByRole(`button`, { name: /Amidogen/ })
  await structures.getByRole(`button`, { name: /Rutile/ }).click()
  await expect(controls.getByLabel(`Ti tensor color`)).toBeVisible()
  await expect(tensor).toHaveValue(`electric_field_gradient`)
  // Scrolling between mouse down and the first move cancels the chip's native drag.
  await viewer.scrollIntoViewIfNeeded()
  await vasp.dragTo(viewer)
  await expect(vasp).toHaveAttribute(`aria-current`, `true`)
  await expect(examples).toContainText(`Calcium aluminosilicate`)
  await expect(controls.getByLabel(`Ca tensor scale multiplier`)).toHaveValue(`12`)
  const viewport = page.viewportSize()
  if (!viewport) throw new Error(`Missing viewport`)
  await page.setViewportSize({ width: 375, height: 844 })
  await auto.uncheck()
  expect(await controls.evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBe(0)
  await page.setViewportSize(viewport)
  await expect(tensor).toHaveValue(`electric_field_gradient`)
  await orca.click()
  await expect(controls.getByLabel(`N tensor color`)).toBeVisible()
  await expect(tensor.locator(`option`)).toHaveCount(3)
  await tensor.selectOption(`hyperfine`)
  await controls.getByLabel(`Tensor label`).selectOption(`isotropic`)
  await expect(viewer.locator(`.atom-label`).first()).toContainText(`MHz`)

  for (const [file, element] of [
    [`aluminosilicate.OUTCAR`, `Ca`],
    [`NH2.out`, `N`],
  ]) {
    await viewer.drop({ files: `src/site/tensors/${file}.gz` })
    await expect(examples).toContainText(file)
    await expect(controls.getByLabel(`${element} tensor scale multiplier`)).toHaveValue(`1`)
    await expect(structures.locator(`[aria-current]`)).toHaveCount(0)
  }
  await orca.click()
  await expect(orca).toHaveAttribute(`aria-current`, `true`)
  await expect(controls.getByLabel(`N tensor color`)).toBeVisible()
  await drop_file(page, viewer, `1\nplain\nO 0 0 0`, `plain.xyz`)
  await expect(examples).toContainText(`plain.xyz`)
  await expect(controls).toContainText(`No site tensors`)
  await expect(settings).toBeHidden()
  await expect(tensor).toBeHidden()
})

test(`trajectory downloads follow the viewport`, async ({ page }) => {
  const requested: string[] = []
  page.on(`request`, (request) => requested.push(request.url()))
  await page.goto(`/trajectory`)
  await expect(page.locator(`.traj-pair .trajectory`)).toHaveCount(2)
  expect(requested.some((url) => url.includes(`mace-omat-qha.xyz.gz`))).toBe(false)
  const bound_demo = page.getByRole(`region`, {
    name: `Bindable visible_properties`,
    exact: true,
  })
  await bound_demo.scrollIntoViewIfNeeded()
  await expect(bound_demo.locator(`.trajectory canvas`)).toBeVisible()
  await expect
    .poll(() => requested.some((url) => url.includes(`mace-omat-qha.xyz.gz`)))
    .toBe(true)
})

test(`chemical potential examples load their individual compressed datasets`, async ({
  page,
}) => {
  await page.goto(`/convex-hull/chempot-diagram`)
  const demo_ids = [
    `ternary`,
    `li_fe_o`,
    `quaternary`,
    `ytos_ti_s_y`,
    `ytos_ti_y_o`,
    `ytos_slice`,
  ]
  for (const demo_id of demo_ids) {
    const section = page.locator(`[data-demo-id="${demo_id}"]`)
    await section.scrollIntoViewIfNeeded()
    await expect(section.locator(`canvas`).first()).toBeVisible()
    if (demo_id === `quaternary`) {
      await expect(section.locator(`.projection-grid .chempot-diagram-3d`)).toHaveCount(4)
    }
    if (demo_id === `ytos_slice`) {
      await expect(section.locator(`.slice-label`)).toHaveText(/ΔμS\s*=\s*−3 eV/)
    }
  }
  // the 2D slice draws SVG, not a canvas
  const slice_2d = page.locator(`[data-demo-id="li_fe_o_slice"]`)
  await slice_2d.scrollIntoViewIfNeeded()
  await expect(slice_2d.locator(`.slice-label`)).toHaveText(/ΔμFe\s*=\s*−1 eV/)
  // horizontal sections have zero-height boxes, which Playwright reports as hidden
  await expect(slice_2d.locator(`g[data-series-id] > path[stroke]`)).not.toHaveCount(0)
})

test(`element pages use local photos and keep the miniature table within a phone viewport`, async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/iron`)
  await expect(page.locator(`.viz img`)).toHaveAttribute(`src`, `/elements/26-iron.avif`)
  const table = page.getByRole(`region`, { name: `Periodic table` })
  await table.scrollIntoViewIfNeeded()
  await expect(table.locator(`[data-element-symbol="Og"]`)).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0)
})

// deferral itself is covered by the on-demand loop above
test(`galleries reserve space for deferred examples`, async ({ page }) => {
  await page.goto(`/periodic-table`)
  const quadrant = page.getByRole(`region`, { name: `4-fold Split`, exact: true })
  await expect(quadrant.locator(`.placeholder`)).toHaveCount(1)
  expect((await quadrant.boundingBox())?.height).toBeGreaterThanOrEqual(400)
  await quadrant.scrollIntoViewIfNeeded()
  await expect(quadrant.locator(`[data-element-symbol="Og"]`)).toBeVisible()
})
