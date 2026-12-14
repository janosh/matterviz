import { readFile as read_file } from 'node:fs/promises'
import { gunzipSync as gunzip_sync } from 'node:zlib'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { require_bbox, wait_for_3d_canvas } from '../helpers.ts'

const extxyz_frame_coordinates = (content: string, frame_idx: number): number[][] => {
  const lines = content.trim().split(`\n`)
  const n_sites = Number(lines[0])
  if (!Number.isInteger(n_sites) || n_sites <= 0) {
    throw new Error(`Invalid extXYZ site count '${lines[0]}'`)
  }
  const frame_start = frame_idx * (n_sites + 2)
  return lines
    .slice(frame_start + 2, frame_start + 2 + n_sites)
    .map((line) => line.trim().split(/\s+/).slice(1, 4).map(Number))
}

const max_coordinate_delta = (first: number[][], second: number[][]): number =>
  Math.max(
    ...first.flatMap((site, site_idx) =>
      site.map((coordinate, axis) => Math.abs(coordinate - second[site_idx][axis])),
    ),
  )

const download_extxyz = async (page: Page, explorer: Locator): Promise<string> => {
  const export_toggle = explorer.locator(`button.trajectory-export-toggle`)
  await export_toggle.click()
  const export_pane = explorer.locator(`.draggable-pane.export-pane.pane-open`)
  await expect(export_pane).toBeVisible()
  // inclusive 1-based: frames 1-2
  await export_pane.locator(`label:has-text("End Frame") input[type="number"]`).fill(`2`)
  const extxyz_download = page.waitForEvent(`download`)
  await export_pane.getByRole(`button`, { name: `Download extXYZ` }).click()
  const download = await extxyz_download
  const download_path = await download.path()
  if (!download_path) throw new Error(`Unable to read downloaded extXYZ trajectory`)
  await export_toggle.click()
  return read_file(download_path, `utf8`)
}

const navigate_client_side = async (page: Page, href: string): Promise<void> => {
  await page.evaluate((target_href) => {
    const link = document.createElement(`a`)
    link.id = `client-nav-fixture`
    link.href = target_href
    link.textContent = `Open fixture`
    document.body.append(link)
  }, href)
  await page.locator(`#client-nav-fixture`).click()
}

const select_supercell = async (explorer: Locator, scale: number): Promise<void> => {
  // The cell selector is hover-revealed viewer chrome: a pointer parked on the toolbar
  // leaves it at opacity 0 behind the legend, so enter the viewer first
  await explorer.locator(`.trajectory-pane .trajectory`).hover()
  await explorer.locator(`.cell-select .toggle-btn`).click() // the menu opens only on click
  const preset = explorer
    .locator(`.cell-select .preset-btn`)
    .filter({ hasText: String(scale) })
    .first()
  await preset.evaluate((button: HTMLButtonElement) => button.click())
}

const url_params = (page: Page): Record<string, string> =>
  Object.fromEntries(new URL(page.url()).searchParams)

const open_explorer = async (page: Page): Promise<void> => {
  await page.goto(`/spectral/phonon-mode-explorer`, { waitUntil: `networkidle` })
  await wait_for_3d_canvas(page, `#phonon-mode-explorer`, 15_000)
}

const open_menu = async (explorer: Locator, name: string): Promise<void> => {
  await explorer.locator(`.structure`).hover()
  await explorer.getByRole(`button`, { name, exact: true }).click()
}

test.describe(`PhononModeExplorer`, () => {
  test(`synchronizes mode controls, spectra, and trajectory playback`, async ({ page }) => {
    await open_explorer(page)
    const symmetry_errors: string[] = []
    page.on(`console`, (message) => {
      if (message.text().includes(`Symmetry analysis failed`))
        symmetry_errors.push(message.text())
    })
    const explorer = page.locator(`#phonon-mode-explorer`)
    const summary = explorer.getByTestId(`phonon-mode-summary`)
    await expect(summary).toContainText(`Mode 4`)
    await expect(explorer.getByRole(`application`, { name: /Wave Vector/ })).toBeVisible()
    const panel_heights = await explorer.evaluate((root) => {
      const pane = root.querySelector(`.plot-pane`)?.getBoundingClientRect().height ?? 0
      const bands =
        root.querySelector(`.plot-pane .scatter`)?.getBoundingClientRect().height ?? 0
      return { pane, bands }
    })
    expect(panel_heights.bands).toBeGreaterThan(0)
    expect(Math.abs(panel_heights.pane - panel_heights.bands)).toBeLessThan(2)

    const trajectory_viewer = explorer.locator(`.trajectory-pane .trajectory`)
    const trajectory_controls = trajectory_viewer.locator(`.trajectory-controls`)
    const step_input = explorer.locator(`.trajectory-controls .step-input`)
    await explorer.locator(`.plot-pane`).hover()
    await expect(trajectory_controls).toHaveCSS(`opacity`, `0`)
    await trajectory_viewer.hover()
    await expect(trajectory_controls).toHaveCSS(`opacity`, `1`)
    await step_input.focus()
    await explorer.locator(`.plot-pane`).hover()
    await expect(trajectory_controls).toHaveCSS(`opacity`, `0`)
    await trajectory_viewer.hover()
    const step_slider = explorer.locator(`.trajectory-controls .step-slider`)
    await step_slider.evaluate((slider: HTMLInputElement) => {
      slider.dispatchEvent(new PointerEvent(`pointerdown`, { bubbles: true }))
      slider.value = `12`
      slider.dispatchEvent(new Event(`input`, { bubbles: true }))
      slider.dispatchEvent(new Event(`change`, { bubbles: true }))
    })
    const pause_button = explorer.getByRole(`button`, { name: `Pause` })
    await expect(pause_button).toBeVisible()
    // the scrub (slider index 12, shown as frame 13) resumed playback, which moves on past it
    await expect.poll(async () => Number(await step_input.inputValue())).toBeGreaterThan(13)
    await pause_button.click()

    const cell_toggle = explorer.locator(`.cell-select .toggle-btn`)
    await expect(cell_toggle).toContainText(`3`)
    await select_supercell(explorer, 2)
    await expect(cell_toggle).toContainText(`2`)
    for (const symbol of [`Na`, `Cl`]) {
      await expect(
        explorer.locator(`.legend-item:has(button[aria-label="Hide ${symbol} atoms"]) sub`),
      ).toHaveText(`8`)
    }

    const initial_extxyz = await download_extxyz(page, explorer)

    // markers are only a few px wide, so a click a few px off one still selects it, and the
    // cursor turns into a hand there. The LA branch is well separated from its neighbours
    const la_point = explorer.getByRole(`button`, { name: `Select band 3, q-point 4` })
    const la_box = await require_bbox(la_point, `band 3 q-point 4 marker`)
    const plot_svg = explorer.getByRole(`application`, { name: /Wave Vector/ })
    const near_miss = [la_box.x + la_box.width + 3, la_box.y + la_box.height / 2] as const
    await page.mouse.move(...near_miss)
    await expect(plot_svg).toHaveCSS(`cursor`, `pointer`)
    // far from every marker the click would select nothing, so the crosshair returns
    await page.mouse.move(la_box.x + la_box.width + 40, la_box.y + la_box.height / 2 + 40)
    await expect(plot_svg).toHaveCSS(`cursor`, `crosshair`)
    await page.mouse.click(...near_miss)
    await expect(summary).toContainText(`Mode 3`)
    await expect(summary).toContainText(`q = [0.375, 0, 0.375]`)

    const band_point = explorer.getByRole(`button`, {
      name: `Select band 4, q-point 4`,
    })
    await band_point.press(`Enter`)
    await expect(summary).toContainText(`q = [0.375, 0, 0.375]`)
    await expect(explorer.locator(`.effect-ring.selected`)).toHaveCount(1)

    await step_input.fill(`1`)
    await explorer.getByRole(`button`, { name: `Next step`, exact: true }).click()
    await expect(step_input).toHaveValue(`2`)

    const selected_extxyz = await download_extxyz(page, explorer)
    const frame_zero = extxyz_frame_coordinates(selected_extxyz, 0)
    const frame_one = extxyz_frame_coordinates(selected_extxyz, 1)
    expect(
      max_coordinate_delta(frame_zero, extxyz_frame_coordinates(initial_extxyz, 0)),
    ).toBeGreaterThan(1e-6)
    expect(max_coordinate_delta(frame_zero, frame_one)).toBeGreaterThan(1e-6)

    await open_menu(explorer, `Phonon settings`)
    const qpoint_select = explorer.getByLabel(`q-point`, { exact: true })
    await qpoint_select.selectOption(`2`)
    await expect(summary).toContainText(`q = [0.25, 0, 0.25]`)

    // the IR spectrum sits beside the dispersion: hovering a peak rings its Γ modes on the bands
    // (the reverse band → stick link is covered in PhononModeExplorer.test.svelte.ts)
    const stick = explorer.locator(`line.mode-stick`).nth(1)
    const stick_box = await require_bbox(stick, `second IR stick`)
    await page.mouse.move(
      stick_box.x + stick_box.width - 2,
      stick_box.y + stick_box.height / 2,
    )
    await expect(explorer.locator(`.peak-band-marker`).first()).toBeVisible()
    await expect(stick).toHaveClass(/highlighted/)
    await page.mouse.move(0, 0)
    await expect(explorer.locator(`.peak-band-marker`)).toHaveCount(0)

    await stick.click({ force: true })
    await expect(summary).toContainText(`Mode 5`)
    await expect(stick).toHaveClass(/selected/)
    expect(symmetry_errors).toEqual([])
  })

  // The inset's tooltip is position: fixed at the pointer, so no ancestor may become the
  // containing block of fixed descendants (Trajectory's `contain: layout` pinned it to the
  // viewer's corner, hundreds of px from the cursor)
  test(`the Brillouin zone inset's tooltip opens at the pointer`, async ({ page }) => {
    await open_explorer(page)
    const inset = page.locator(`#phonon-mode-explorer .bz-inset`)
    const canvas = inset.locator(`canvas`)
    await expect(canvas).toHaveAttribute(`width`, /^[1-9]\d*$/)
    await inset.scrollIntoViewIfNeeded()
    // on the Γ chip of the selected q-point: HTML over the canvas, whose pointer moves must not
    // reach the scene's raycast (which hovered the zone behind it and dropped the tooltip)
    const box = await require_bbox(
      inset.locator(`.sym-label`, { hasText: /^\s*Γ\s*$/ }),
      `Γ label`,
    )
    const pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const tooltip = inset.locator(`.plot-tooltip`)
    // glide in (the scene raycasts on pointermove), again until its first frames are drawn
    await expect(async () => {
      await page.mouse.move(pointer.x - 10, pointer.y - 10)
      await page.mouse.move(pointer.x, pointer.y, { steps: 5 })
      await expect(tooltip).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 10_000 })
    await expect(tooltip).toContainText(`(0, 0, 0)`) // the chip's k-point, not a face's
    await page.mouse.move(pointer.x + 1, pointer.y + 1) // still there after another move
    await expect(tooltip).toContainText(`(0, 0, 0)`)
    const tip = await require_bbox(tooltip, `BZ inset tooltip`)
    const gap_x = Math.max(tip.x - pointer.x, pointer.x - (tip.x + tip.width), 0)
    const gap_y = Math.max(tip.y - pointer.y, pointer.y - (tip.y + tip.height), 0)
    // placed beside the cursor glyph, so within a few dozen px of the pointer on both axes
    expect(Math.hypot(gap_x, gap_y)).toBeLessThan(40)
  })

  // The inset's hover button grows it to about half the viewer and back; a symmetry chip
  // (or the path) clicked there selects its q-point, as a band click does
  test(`the Brillouin zone inset enlarges and selects q-points on click`, async ({ page }) => {
    await open_explorer(page)
    const explorer = page.locator(`#phonon-mode-explorer`)
    const inset = explorer.locator(`.bz-inset`)
    await expect(inset.locator(`canvas`)).toHaveAttribute(`width`, /^[1-9]\d*$/)
    await inset.scrollIntoViewIfNeeded()
    const structure_box = await require_bbox(
      explorer.locator(`.trajectory-pane .structure`),
      `viewer`,
    )
    const small = await require_bbox(inset, `inset`)
    await inset.hover()
    const toggle = inset.getByRole(`button`, { name: `Enlarge Brillouin zone` })
    await toggle.click()
    await expect(inset.getByRole(`button`, { name: `Shrink Brillouin zone` })).toBeVisible()
    await expect
      .poll(async () => (await require_bbox(inset, `inset`)).width)
      .toBeCloseTo(Math.min(structure_box.width * 0.5, structure_box.height * 0.7), 0)
    expect((await require_bbox(inset, `inset`)).width).toBeGreaterThan(small.width * 1.5)

    const summary = explorer.getByTestId(`phonon-mode-summary`)
    await expect(summary).toContainText(`q = [0, 0, 0]`)
    await inset.locator(`.sym-label`, { hasText: /^\s*X\s*$/ }).click()
    await expect(summary).toContainText(`q = [0.5, 0, 0.5]`)

    await inset.getByRole(`button`, { name: `Shrink Brillouin zone` }).click()
    await expect
      .poll(async () => (await require_bbox(inset, `inset`)).width)
      .toBeCloseTo(small.width, 0)
  })

  // The bar's fullscreen takes the whole explorer, its panes edge to edge below the title row
  test(`fullscreen fills the screen with both panes`, async ({ page }) => {
    await open_explorer(page)
    const explorer = page.locator(`#phonon-mode-explorer`)
    await explorer.locator(`.trajectory`).hover()
    await explorer.locator(`.trajectory-controls .fullscreen-button`).click()
    await expect
      .poll(() => page.evaluate(() => document.fullscreenElement?.id ?? null))
      .toBe(`phonon-mode-explorer`)
    const layout = await page.evaluate(() => {
      const panes = document.querySelector(`#phonon-mode-explorer .panes`)
      if (!panes) throw new Error(`no panes`)
      const { left, right, bottom } = panes.getBoundingClientRect()
      return {
        edges: [left, right, bottom].map(Math.round),
        screen: [0, innerWidth, innerHeight],
        bottom_rule: getComputedStyle(panes).borderBottomWidth,
      }
    })
    expect(layout.edges).toEqual(layout.screen)
    expect(layout.bottom_rule).toBe(`0px`)
  })

  test(`plays every frame across the loop boundary`, async ({ page }) => {
    // Mock time only here: advance every frame explicitly, even on slow software GPUs.
    await page.clock.install({ time: 0 })
    await page.clock.pauseAt(60_000)
    await open_explorer(page)
    const explorer = page.locator(`#phonon-mode-explorer`)
    await explorer.locator(`.trajectory`).hover()
    await explorer.getByRole(`button`, { name: `Pause` }).click()
    const step_input = explorer.locator(`.step-input`)
    await step_input.fill(`47`) // 1-based: index 46 of 48
    const visited_frames = [Number(await step_input.inputValue())]
    await explorer.getByRole(`button`, { name: `Play`, exact: true }).click()
    for (let tick = 0; tick < 64 && visited_frames.length < 3; tick++) {
      await page.clock.runFor(16)
      const frame = Number(await step_input.inputValue())
      if (frame !== visited_frames.at(-1)) visited_frames.push(frame)
    }
    expect(visited_frames).toEqual([47, 48, 1])
    await explorer.getByRole(`button`, { name: `Pause` }).click()
  })

  test(`frames complete the polyhedra picked in the viewer's controls`, async ({ page }) => {
    await open_explorer(page)
    // rock salt completes the same octahedra in every neighbor mode, a perovskite does not
    const picker = page.getByRole(`region`, { name: `Demo fixtures` })
    await picker.getByRole(`button`, { name: /BaTiO3 cubic/ }).click()
    const explorer = page.locator(`#phonon-mode-explorer`)
    await expect(explorer.getByRole(`button`, { name: `Hide Ba atoms` })).toBeVisible()
    const viewer = explorer.locator(`.trajectory-pane .trajectory`)
    // exported frames include the corner copies completion adds; the toolbar is hover-revealed
    const n_sites = async () => {
      await viewer.hover()
      return Number((await download_extxyz(page, explorer)).split(`\n`, 1)[0])
    }
    const default_sites = await n_sites()
    await viewer.hover()
    await explorer.locator(`button.structure-controls-toggle`).click()
    await explorer.locator(`[data-key="show_polyhedra"] select`).selectOption(`always`)
    await explorer
      .locator(`[data-key="polyhedra_neighbor_mode"] select`)
      .selectOption(`bonded`)
    await expect.poll(n_sites).toBeGreaterThan(default_sites)
  })

  test(`picker swaps mode datasets and accepts local phonopy output`, async ({ page }) => {
    await open_explorer(page)
    const picker = page.getByRole(`region`, { name: `Demo fixtures` })
    await expect(picker.locator(`.file-item`)).toHaveCount(9)
    await expect(picker.getByRole(`button`, { name: /NaCl rock salt/ })).toHaveClass(/active/)
    const detail = page.getByTestId(`phonon-fixture-detail`)
    await expect(detail).toContainText(`2 atoms · 6 branches · eigenvectors at all 5 q-points`)

    // Fixtures load lazily; the sparse CsPbI3 file stores eigenvectors at every third q-point
    // and a band click between them snaps to the nearest one that can animate
    await picker.getByRole(`button`, { name: /CsPbI3/ }).click()
    await expect.poll(() => url_params(page).file).toBe(`CsPbI3-Pnma-band.yaml.gz`)
    await wait_for_3d_canvas(page, `#phonon-mode-explorer`, 15_000)
    const explorer = page.locator(`#phonon-mode-explorer`)
    const summary = explorer.getByTestId(`phonon-mode-summary`)
    await expect(detail).toContainText(`eigenvectors at 15 of 35 q-points`)
    await expect(summary).toContainText(`eigenvectors at 15/35 q-points`)
    await expect(summary).toContainText(`Γ q = [0, 0, 0]`)
    await open_menu(explorer, `Phonon settings`)
    await expect(
      explorer.getByLabel(`q-point`, { exact: true }).locator(`option:disabled`),
    ).toHaveCount(20)
    // ~2100 band markers draw on canvas: walk the keyboard cursor to band 1, q-point 3
    const band_plot = explorer.locator(`svg[role="application"]`).first()
    // the plot's own keyboard announcer, not a StatusMessage's (always mounted) status region
    const announced = band_plot.locator(`..`).locator(`.sr-only[aria-live="polite"]`)
    await band_plot.press(`Home`)
    for (let step = 0; step < 5; step++) {
      if ((await announced.textContent())?.includes(`Select band 1, q-point 3`)) break
      await band_plot.press(`ArrowRight`)
    }
    await expect(announced).toContainText(`Select band 1, q-point 3`)
    await band_plot.press(`Enter`)
    await expect(summary).toContainText(`Mode 1`)
    await expect(summary).toContainText(`q = [0.25, 0, 0]`)
    await expect.poll(() => url_params(page)).toMatchObject({ qpoint: `4`, mode: `1` })
    await explorer.getByRole(`button`, { name: `Next mode` }).click()
    await expect(summary).toContainText(`Mode 2`)

    await picker.getByRole(`button`, { name: /α-quartz/ }).click()
    await expect.poll(() => url_params(page).file).toBe(`SiO2-gamma.yaml.gz`)
    await wait_for_3d_canvas(page, `#phonon-mode-explorer`, 15_000)
    await expect(detail).toContainText(`Γ-only file with Born charges and Raman tensors`)
    await expect(summary).toContainText(`q = [0, 0, 0]`)
    await open_menu(explorer, `Modes`)
    await explorer.getByRole(`button`, { name: `Raman`, exact: true }).click()
    await expect.poll(() => url_params(page).spectrum).toBe(`raman`)
    await expect(explorer.locator(`.plot-pane`)).toContainText(`Raman activity`)

    const co2_yaml = gunzip_sync(
      await read_file(`src/site/phonons/ir-raman/CO2-gamma.yaml.gz`),
    ).toString()
    await explorer.evaluate(
      (root, { content, filename }) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([content], filename, { type: `text/yaml` }))
        root.dispatchEvent(new DragEvent(`drop`, { bubbles: true, dataTransfer: transfer }))
      },
      { content: co2_yaml, filename: `local-CO2.yaml` },
    )
    await expect(page.getByTestId(`phonon-fixture-detail`)).toContainText(`Local upload`)
    await expect(explorer.getByTestId(`phonon-mode-summary`)).toContainText(`local-CO2.yaml`)
    await expect(picker.locator(`.file-item.active`)).toHaveCount(0)
    await expect(explorer.getByRole(`button`, { name: `Hide C atoms` })).toBeVisible()
    await expect(explorer.getByRole(`button`, { name: `Hide O atoms` })).toBeVisible()
    await expect.poll(() => url_params(page)).toEqual({})

    await navigate_client_side(page, `/spectral/phonon-mode-explorer?file=SiO2-gamma.yaml.gz`)
    await wait_for_3d_canvas(page, `#phonon-mode-explorer`, 15_000)
    const restored_summary = page.getByTestId(`phonon-mode-summary`)
    await expect(restored_summary).toContainText(`q = [0, 0, 0]`)
    await expect(restored_summary).not.toContainText(`local-CO2.yaml`)
  })

  // Bundled fixtures have no URL, so a dragged chip carries only its name, which the file-drop
  // handler used to fetch as a relative path and report as a failed load
  test(`a fixture chip dropped on the explorer loads that fixture`, async ({ page }) => {
    await open_explorer(page)
    await page.locator(`#phonon-mode-explorer`).evaluate((root) => {
      const name = `SiO2-gamma.yaml.gz`
      const transfer = new DataTransfer()
      transfer.setData(`application/json`, JSON.stringify({ name, url: name }))
      transfer.setData(`text/plain`, name)
      root.dispatchEvent(new DragEvent(`drop`, { bubbles: true, dataTransfer: transfer }))
    })
    await expect.poll(() => url_params(page).file).toBe(`SiO2-gamma.yaml.gz`)
    await expect(page.getByTestId(`phonon-fixture-detail`)).toContainText(
      `Γ-only file with Born charges and Raman tensors`,
    )
  })

  test(`persists the fixture and non-default explorer state in the URL`, async ({ page }) => {
    await open_explorer(page)
    await expect.poll(() => url_params(page)).toEqual({ file: `NaCl-Gamma-X-band.yaml` })

    const explorer = page.locator(`#phonon-mode-explorer`)
    await open_menu(explorer, `Phonon settings`)
    await explorer.getByLabel(`q-point`, { exact: true }).selectOption(`3`)
    await explorer.getByLabel(`Mode`, { exact: true }).selectOption(`4`)
    await explorer.locator(`.amplitude-control input`).fill(`0.42`)
    await explorer.getByLabel(`Eigenvectors`).check()
    await explorer.getByLabel(`Frame rate`).fill(`18`) // in the settings menu, not the bar
    await explorer.getByLabel(`Band coloring`).selectOption({ label: `Na share` })
    await select_supercell(explorer, 2)
    const inset = explorer.locator(`.bz-inset`)
    await inset.hover()
    await inset.getByRole(`button`, { name: `Enlarge Brillouin zone` }).click()

    await expect
      .poll(() => url_params(page))
      .toEqual({
        file: `NaCl-Gamma-X-band.yaml`,
        qpoint: `4`,
        mode: `5`,
        amplitude: `0.42`,
        supercell: `2x2x2`,
        fps: `18`,
        vectors: `1`,
        color_by: `element:Na`,
        bz_large: `1`,
      })

    await page.reload({ waitUntil: `networkidle` })
    await wait_for_3d_canvas(page, `#phonon-mode-explorer`, 15_000)

    const restored = page.locator(`#phonon-mode-explorer`)
    const restored_summary = restored.getByTestId(`phonon-mode-summary`)
    await expect(restored_summary).toContainText(`Mode 5`)
    await expect(restored_summary).toContainText(`q = [0.375, 0, 0.375]`)
    await open_menu(restored, `Phonon settings`)
    await expect(restored.locator(`.amplitude-control input`)).toHaveValue(`0.42`)
    await expect(restored.getByLabel(`Frame rate`)).toHaveValue(`18`)
    await expect(restored.getByLabel(`Eigenvectors`)).toBeChecked()
    await expect(restored.locator(`.cell-select .toggle-btn`)).toContainText(`2`)
    await expect(restored.getByLabel(`Band coloring`)).toHaveValue(`2`) // its Na share option
    await expect(restored.locator(`.plot-pane .colorbar .label`)).toHaveText(`Na share`)
    await expect(
      restored.locator(`.bz-inset`).getByRole(`button`, { name: `Shrink Brillouin zone` }),
    ).toHaveAttribute(`aria-pressed`, `true`)
  })

  // Shift+arrows walk the dispersion from the hovered explorer, before the viewer inside, whose
  // plain arrows (frames) would otherwise take them with Shift held
  test(`Shift+arrows step the q-point and mode, not the animation frame`, async ({ page }) => {
    await open_explorer(page)
    const explorer = page.locator(`#phonon-mode-explorer`)
    const summary = explorer.getByTestId(`phonon-mode-summary`)
    await expect(summary).toContainText(`q = [0, 0, 0]`)
    await explorer.locator(`.trajectory-pane .structure`).hover()
    await page.keyboard.press(`Space`) // pause, so the frame only moves by key
    const step_input = explorer.locator(`.trajectory-controls .step-input`)
    const frame = await step_input.inputValue()
    // at the path's start there is no earlier q-point, and the key steps no frame either
    await page.keyboard.press(`Shift+ArrowLeft`)
    await expect(summary).toContainText(`q = [0, 0, 0]`)
    await expect(step_input).toHaveValue(frame)
    await page.keyboard.press(`ArrowLeft`) // plain arrows still step frames
    await expect(step_input).not.toHaveValue(frame)
    await page.keyboard.press(`Shift+ArrowRight`)
    await expect(summary).toContainText(`q = [0.125, 0, 0.125]`)
    await page.keyboard.press(`Shift+ArrowUp`)
    await expect(summary).toContainText(`Mode 5`)
    await page.keyboard.press(`Shift+ArrowDown`)
    await expect(summary).toContainText(`Mode 4`)
  })

  // the bar's export pane records the mode's animation, named after file, mode and q-point
  test(`exports the animation under the mode's name`, async ({ page }) => {
    await open_explorer(page)
    const explorer = page.locator(`#phonon-mode-explorer`)
    await explorer.locator(`.trajectory-pane .structure`).hover()
    await explorer.locator(`.trajectory-export-toggle`).click()
    await explorer.locator(`.plot-pane`).hover({ position: { x: 10, y: 15 } })
    await expect(explorer.locator(`.trajectory-controls`)).toHaveCSS(`pointer-events`, `auto`)
    await expect(explorer.getByLabel(`File name`).first()).toHaveValue(
      `NaCl-Gamma-X-band-mode-4-q1`,
    )
  })
})

test(
  `a fixture picked before the initial one finishes loading still reaches the URL`,
  { tag: `@source` },
  async ({ page }) => {
    // hold the default fixture's chunk so the click below supersedes the URL-driven load
    let release_default = (): void => {}
    const default_held = new Promise<void>((resolve) => (release_default = resolve))
    await page.route(`**/NaCl-Gamma-X-band.yaml*`, async (route) => {
      await default_held
      await route.continue()
    })
    await page.goto(`/spectral/phonon-mode-explorer`)
    // the SSR picker is visible before hydration, so retry the click until it takes effect
    await expect(async () => {
      await page.getByRole(`button`, { name: /MgB2/ }).click()
      await expect(page.getByTestId(`phonon-fixture-detail`)).toContainText(
        `Metal without Born charges`,
        { timeout: 500 },
      )
    }).toPass()
    await expect.poll(() => url_params(page)).toEqual({ file: `MgB2-band.yaml.gz` })
    await expect(page.getByTestId(`phonon-mode-summary`)).toContainText(`MgB2-band.yaml.gz`)
    const default_response = page.waitForResponse(`**/NaCl-Gamma-X-band.yaml*`)
    release_default()
    await default_response
    // the late default response must not clobber the user's choice; networkidle gives the page
    // time to parse and (wrongly) apply it before checking
    await page.waitForLoadState(`networkidle`)
    await expect(page.getByTestId(`phonon-mode-summary`)).toContainText(`MgB2-band.yaml.gz`)
    expect(url_params(page)).toEqual({ file: `MgB2-band.yaml.gz` })
  },
)
