import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, test } from '@playwright/test'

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
