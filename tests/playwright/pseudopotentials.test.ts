import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, type Locator, test } from '@playwright/test'
import { decode_canvas_png, require_bbox } from './helpers.ts'

test(`axis titles explain themselves, subshells pick the orbital`, async ({ page }) => {
  await page.goto(`/elements/pseudopotentials?element=Fe`)
  const viewer = page.locator(`.pseudopotential-viewer`)
  const axis_titles = viewer.locator(`.scatter .description`)
  const tooltip = page.getByRole(`tooltip`)
  await axis_titles.first().hover()
  await expect(tooltip).toHaveText(`Distance from the nucleus`)
  await axis_titles.nth(1).hover()
  await expect(tooltip).toContainText(`Radial part φ of each orbital`)

  // Mn's two files suggest different cutoffs, which splits its tile without hiding its symbol
  const symbol = page.locator(`.periodic-table [data-element-symbol=Mn]:has(.segment) .symbol`)
  await symbol.hover()
  const scores = page.locator(`.periodic-table .plot-tooltip`)
  await expect(scores).toContainText(/standard:\s+1310 eV\s*stringent:\s+1770 eV/)

  // only the units of what is plotted, whose axes follow them
  const energy_unit = viewer.getByRole(`radiogroup`, { name: `Energy unit` })
  await expect(energy_unit).toHaveCount(0)
  await viewer.locator(`.plot-controls select`).selectOption(`Local potential`)
  const y_title = viewer.locator(`.scatter text.axis-label`).nth(1)
  await expect(y_title).toHaveText(`Vloc(r) (eV)`)
  await expect(viewer.locator(`.scatter`)).toContainText(`−800`)
  await energy_unit.getByRole(`radio`, { name: `Ry` }).click()
  await expect(y_title).toHaveText(`Vloc(r) (Ry)`)
  await expect(viewer.locator(`.scatter`)).not.toContainText(`−800`)

  await viewer
    .getByRole(`button`, { name: `3d: 6 valence electrons, simulated explicitly. 4 unpaired` })
    .first()
    .click()
  await expect(viewer.getByLabel(`Orbital in 3D`)).toHaveValue(`3D`)

  const scene = viewer.locator(`.structure`).first()
  const colorbar = scene.locator(`.slice-colorbar`)
  // the color bar stays clear of the buttons, also in the narrow half of a split view
  for (const layout of [`3D + 2D cross-section`, `2D cross-section`]) {
    await scene.hover()
    await scene.getByRole(`button`, { name: /^View layout/ }).click()
    await page.getByText(layout, { exact: true }).click()
    await expect(colorbar).toBeVisible()
    await expect(async () => {
      const bar = await require_bbox(colorbar)
      const buttons = await require_bbox(scene.locator(`.control-buttons`))
      const is_beside = bar.x + bar.width <= buttons.x
      expect(is_beside || bar.y >= buttons.y + buttons.height, layout).toBe(true)
    }).toPass()
  }
  // the plane is square, but its background fills the wider view without a visible edge
  const plane = await require_bbox(scene.locator(`.volume-slice canvas`))
  const edge_x = plane.x + (plane.width - plane.height) / 2
  expect(edge_x).toBeGreaterThan(plane.x + 10)
  const clip = { x: edge_x - 4, y: plane.y + 0.7 * plane.height, width: 8, height: 1 }
  const strip = await decode_canvas_png(page, await page.screenshot({ clip }))
  const spreads = await strip.evaluate(({ data }) =>
    [0, 1, 2].map((channel) => {
      const values = data.filter((_, idx) => idx % 4 === channel)
      return Math.max(...values) - Math.min(...values)
    }),
  )
  await strip.dispose()
  expect(Math.max(...spreads)).toBeLessThanOrEqual(2)
  // both files share one color range, and a new orbital keeps a plane someone moved
  const other = viewer.locator(`.structure`).nth(1)
  await other.hover()
  await other.getByRole(`button`, { name: /^View layout/ }).click()
  await page.getByText(`2D cross-section`, { exact: true }).click()
  const ticks = (view: Locator) => view.locator(`.slice-colorbar .tick-label`).allInnerTexts()
  await expect(async () => {
    expect((await ticks(scene)).length).toBeGreaterThan(2)
    expect(await ticks(other)).toEqual(await ticks(scene))
  }).toPass()
  const position = scene.getByLabel(`Slice position on canvas`)
  await position.fill(`0.4`)
  const old_ticks = await ticks(scene)
  await viewer.getByLabel(`Orbital in 3D`).selectOption(`4S`)
  await expect(async () => expect(await ticks(scene)).not.toEqual(old_ticks)).toPass()
  expect(await ticks(other)).toEqual(await ticks(scene))
  await expect(position).toHaveValue(`0.4`)
})

test(`3D views and shell diagrams fit narrow windows`, async ({ page }) => {
  await page.goto(`/elements/pseudopotentials?element=Hf`) // with an f shell, the widest diagram
  await expect(page.locator(`figure .structure`)).toHaveCount(2, { timeout: 30_000 })
  for (const width of [320, 390, 600, 700]) {
    await page.setViewportSize({ width, height: 900 })
    const cut_off = () =>
      page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll(`figure, .subshells`)].map(
          (node) => node.scrollWidth - node.clientWidth,
        ),
      )
    await expect.poll(cut_off, { message: `${width} px` }).toEqual([0, 0, 0, 0, 0])
  }
})

test(`the URL restores and follows the controls`, async ({ page }) => {
  const query = `pins=PBEsol.O_std+Fe_std&compound=SiO2&view=local&channel=2P&shape=2&isovalue=40&core=0&length_unit=Bohr&energy_unit=Ry&color_by=delta`
  // The bundled PBE file stands in for all of oxygen's. The iron pin can't load, but stays in
  // the link.
  const oxygen = gunzipSync(readFileSync(`static/pseudopotentials/O_std.upf.gz`))
  await page.route(`https://raw.githubusercontent.com/PseudoDojo/**`, (route) =>
    route.request().url().includes(`/O_`) ? route.fulfill({ body: oxygen }) : route.abort(),
  )
  await page.goto(`/elements/pseudopotentials?${query}`)
  const viewer = page.locator(`.pseudopotential-viewer`)
  const isovalue = viewer.getByRole(`slider`, { name: `Isovalue` })
  await expect(isovalue).toHaveValue(`40`, { timeout: 30_000 })
  await expect(viewer.getByRole(`combobox`, { name: `Plot` })).toHaveValue(`local`)
  await expect(viewer.getByRole(`combobox`, { name: `Orbital in 3D` })).toHaveValue(`2P`)
  await expect(viewer.getByRole(`checkbox`, { name: `Core radius` })).not.toBeChecked()
  await expect(page.getByRole(`combobox`, { name: `Color by` })).toHaveValue(`delta`)
  for (const name of [`Bohr`, `Ry`, `pz`])
    await expect(viewer.getByRole(`radio`, { name, exact: true })).toBeChecked()
  const actions = viewer.locator(`.title .actions`).first()
  await expect(actions).toHaveCSS(`opacity`, `0`)
  await viewer.locator(`figure`).first().hover()
  await expect(actions).toHaveCSS(`opacity`, `1`)
  const titles = viewer.locator(`.title strong`)
  await expect(titles).toHaveText([`O standard`, `O stringent`, `O PBEsol standard`])
  // set by oxygen. The stringent files need the same here
  const output = page.locator(`.table-controls output`)
  await expect(output).toContainText(/84 Ry with standard files:\s+O 84, Si 36/)
  await viewer.getByRole(`checkbox`, { name: `Core radius` }).check()
  await isovalue.fill(`60`)
  await expect(page).toHaveURL(
    `/elements/pseudopotentials?${query.replace(`=40&core=0`, `=60`)}`,
  )
  const compound = page.getByRole(`textbox`, { name: `Cutoff of a compound` })
  await compound.fill(`EuO`) // Eu has only a semicore file
  await expect(output).toContainText(/104 Ry with standard files:\s+Eu 104, O 84/)
  // PseudoDojo scored only its PBE files, and has no standard La file with spin-orbit coupling
  await page.getByRole(`combobox`, { name: `Set` }).selectOption(`PBE-SO`)
  await expect(page.getByRole(`combobox`, { name: `Color by` })).toHaveValue(`cutoff`)
  await compound.fill(`La2O3`)
  await expect(output).toContainText(
    /84 Ry with standard files:\s+O 84\s+\(none known for La\)/,
  )
})
