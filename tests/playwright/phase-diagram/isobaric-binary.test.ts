import { expect, type Locator, type Page, test } from '@playwright/test'
import {
  download_file,
  drop_file,
  EXPECT_TIMEOUT,
  goto_hydrated,
  IS_CI,
  require_bbox,
} from '../helpers.ts'

const LOAD_TIMEOUT = IS_CI ? 20_000 : 8000

function get_diagram_elements(page: Page): { diagram: Locator; svg: Locator } {
  const diagram = page.locator(`div.binary-phase-diagram`).first()
  return { diagram, svg: diagram.locator(`:scope > svg`) }
}

test.describe(`IsobaricBinaryPhaseDiagram`, () => {
  test.beforeEach(async ({ page }) => {
    await goto_hydrated(page, `/phase-diagram`)
    const { svg } = get_diagram_elements(page)
    await expect(svg.locator(`.phase-regions path`).first()).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
  })

  test(`renders accessible diagram structure, axes and styled special points, and resizes with the viewport`, async ({
    page,
  }) => {
    const { diagram, svg } = get_diagram_elements(page)
    for (const [selector, minimum] of [
      [`.phase-regions path`, 3],
      [`g.x-axis > g text`, 4],
      [`g.y-axis > g text`, 4],
      [`.boundaries path`, 1],
      [`.special-points .special-point-marker`, 1],
      [`.grid line`, 8],
      [`.region-labels text`, 2],
    ] as const)
      expect(await svg.locator(selector).count(), selector).toBeGreaterThanOrEqual(minimum)
    await expect(diagram).toHaveAttribute(`role`, `img`)
    await expect(diagram).toHaveAttribute(`aria-label`, /phase diagram/i)
    await expect(svg).toHaveAttribute(`role`, `application`)
    await expect(svg).toHaveAttribute(`aria-label`, /phase diagram/i)
    await expect(svg).toHaveAttribute(`tabindex`, `0`)
    await expect(svg.locator(`.region-labels text`).first()).not.toHaveText(``)
    for (const component of [`A`, `B`]) {
      await expect(
        svg.locator(`text`).filter({ hasText: new RegExp(`^${component}$`) }),
      ).toBeVisible()
    }
    const x_ticks = svg.locator(`g.x-axis > g text`)
    await expect(x_ticks.first()).toHaveText(`0`)
    expect(Number(await x_ticks.last().textContent())).toBeGreaterThanOrEqual(80)
    await expect(
      svg.locator(`g.y-axis text`).filter({ hasText: /Temperature/i }),
    ).toBeVisible()
    await expect(
      svg.locator(`g.x-axis text`).filter({ hasText: /B.*%|at%|wt%/i }),
    ).toBeVisible()
    const special_points = svg.locator(`.special-points`)
    await expect(special_points).toBeVisible()
    const marker = special_points.locator(`.special-point-marker`).first()
    await expect(marker).toHaveAttribute(`fill`, /#\w+/)
    await expect(marker).toHaveAttribute(`stroke`, `white`)
    const labels = special_points.locator(`text`)
    if (await labels.count()) await expect(labels.first()).not.toHaveText(``)

    // responsive: the SVG shrinks with the viewport
    const initial = await require_bbox(svg)
    await page.setViewportSize({ width: 500, height: 400 })
    // the resize lands a frame or more later
    await expect.poll(async () => (await require_bbox(svg)).width).toBeLessThan(initial.width)
  })

  test(`tooltip shows phase info over regions only and hides on leave; click or Enter pins it, click, Escape or Space unpins it`, async ({
    page,
  }) => {
    const { diagram, svg } = get_diagram_elements(page)
    const tooltip = diagram.locator(`.tooltip-container`)
    const region = svg.locator(`.phase-regions path`).first()

    await expect(tooltip).toHaveCount(0)

    await region.hover()
    await expect(tooltip).toBeVisible()
    await expect(tooltip.locator(`header .temperature`)).toHaveText(/^\d[\d.,]* K\b/)
    await expect(tooltip).toContainText(`Composition`)

    await expect(svg.locator(`.phase-regions path.hovered`)).toBeVisible()

    await page.mouse.move(10, 10)
    await expect(tooltip).toHaveCount(0)

    // the bottom and left margins hold axes, not phase regions
    const box = await require_bbox(svg, `diagram svg`)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 5)
    await expect(tooltip).toHaveCount(0)
    await page.mouse.move(box.x + 5, box.y + box.height / 2)
    await expect(tooltip).toHaveCount(0)

    // click or Enter pins the tooltip; click, Escape or Space unpins it
    const leave = async () => {
      await page.mouse.move(10, 10)
      await expect(tooltip).toHaveCount(0)
    }
    await region.hover()
    await expect(tooltip).toBeVisible()
    await expect(tooltip).not.toHaveClass(/pinned/)
    await region.click()
    await expect(tooltip).toHaveClass(/pinned/)
    await expect(diagram.locator(`.pin-hint`)).toBeVisible()
    // a pinned tooltip outlives the pointer leaving; clicking the region again unpins it
    await page.mouse.move(10, 10)
    await expect(tooltip).toBeVisible()
    await expect(tooltip).toHaveClass(/pinned/)
    await region.click()
    await expect(tooltip).not.toHaveClass(/pinned/)
    await leave()

    await region.click()
    await expect(tooltip).toHaveClass(/pinned/)
    await page.keyboard.press(`Escape`)
    await expect(tooltip).not.toHaveClass(/pinned/)
    await leave()

    // Enter pins and Space unpins while the SVG is focused
    await region.hover()
    await expect(tooltip).toBeVisible()
    await svg.focus()
    await page.keyboard.press(`Enter`)
    await expect(tooltip).toHaveClass(/pinned/)
    await page.keyboard.press(`Space`)
    await expect(tooltip).not.toHaveClass(/pinned/)
  })

  test(`double-click copies phase data to clipboard`, async ({ page, context }) => {
    await context.grantPermissions([`clipboard-read`, `clipboard-write`])
    const { diagram, svg } = get_diagram_elements(page)
    const region = svg.locator(`.phase-regions path`).first()

    await region.hover()
    await expect(diagram.locator(`.tooltip-container`)).toBeVisible()

    await region.dblclick()
    await expect(page.locator(`.copy-toast`)).toHaveText(`Copied!`)

    const text = await page.evaluate(() => navigator.clipboard.readText())
    expect(text).toContain(`Temperature:`)
    expect(text).toContain(`Composition:`)
  })

  test(`fullscreen toggle adds and removes class`, async ({ page }) => {
    const { diagram } = get_diagram_elements(page)
    await diagram.hover()

    const btn = diagram.locator(`section.control-buttons .fullscreen-btn`)
    await btn.click()
    await expect(diagram).toHaveClass(/fullscreen/)

    await diagram.hover()
    await btn.click()
    await expect(diagram).not.toHaveClass(/fullscreen/)
  })

  test(`controls pane toggles visibility and edits colors with compact hex fields`, async ({
    page,
  }) => {
    const { diagram, svg } = get_diagram_elements(page)
    await diagram.hover()

    const toggle = diagram.locator(`.phase-diagram-controls-toggle`)
    await toggle.click()

    const pane = diagram.locator(`.phase-diagram-controls-pane`)
    await expect(pane).toBeVisible()

    // Must have at least 4 checkboxes (boundaries, grid, labels, special points)
    expect(await pane.locator(`input[type="checkbox"]`).count()).toBeGreaterThanOrEqual(4)
    // Lone checkboxes pack side by side, and a color's label sits beside its swatch, not above
    const centers = await pane.evaluate((element) => {
      const center_y = (node: Element | null | undefined) => {
        const rect = node?.getBoundingClientRect()
        return rect ? Math.round(rect.top + rect.height / 2) : NaN
      }
      const [first, second] = element.querySelectorAll(
        `.visibility-grid input[type="checkbox"]`,
      )
      const swatch = element.querySelector(`input[type="color"][aria-label="Grid"]`)
      return [
        center_y(first),
        center_y(second),
        center_y(swatch?.closest(`fieldset`)?.querySelector(`legend`)),
        center_y(swatch),
      ]
    })
    expect(centers[1]).toBe(centers[0])
    expect(Math.abs(centers[2] - centers[3])).toBeLessThanOrEqual(2)

    // Toggle first checkbox off - boundaries should hide
    const boundaries = svg.locator(`.boundaries`)
    await expect(boundaries).toBeVisible()
    await pane.locator(`input[type="checkbox"]`).first().uncheck()
    await expect(boundaries).toBeHidden()

    const reset_visibility = pane.getByRole(`button`, { name: `Reset visibility to defaults` })
    await reset_visibility.click()
    await expect(boundaries).toBeVisible()
    await expect(reset_visibility).toHaveCount(0)

    const hex = pane.getByRole(`textbox`, { name: `Grid hex`, exact: true })
    await hex.fill(`#abc`)
    await hex.press(`Tab`)
    await expect(hex).toHaveValue(`#aabbcc`)
    await expect(pane.locator(`input[type="color"][aria-label="Grid"]`)).toHaveValue(`#aabbcc`)
    const field_width = await hex.evaluate((input) => input.getBoundingClientRect().width)
    const pane_width = await pane.evaluate((element) => element.getBoundingClientRect().width)
    expect(field_width).toBeLessThan(pane_width / 2)
  })

  test(`export pane: e toggles it while its chords stay the browser's; format options and functional buttons`, async ({
    page,
  }) => {
    const { diagram } = get_diagram_elements(page)
    const pane = diagram.locator(`.export-pane`)
    await expect(pane).toBeHidden()
    await diagram.hover() // the shortcut follows the pointer

    for (const chord of [`Control+Shift+E`, `Meta+Shift+E`, `Control+E`, `Meta+E`]) {
      await page.keyboard.press(chord)
      await expect(pane, chord).toBeHidden()
    }

    await page.keyboard.press(`e`)
    await expect(pane).toBeVisible()
    await page.keyboard.press(`e`)
    await expect(pane).toBeHidden()

    await diagram.hover()
    await diagram.locator(`.pd-export-toggle`).click()
    await expect(pane).toBeVisible()

    await pane.locator(`input[type="number"]`).fill(`96`)
    for (const format of [`SVG`, `PNG`, `JSON`]) {
      const { filename, content: contents } = await download_file(
        pane.getByRole(`button`, { name: `Download ${format}`, exact: true }),
      )
      expect(filename).toMatch(new RegExp(`\\.${format.toLowerCase()}$`))
      expect(contents.length).toBeGreaterThan(100)
      if (format === `SVG`) expect(contents.toString()).toContain(`<svg`)
      else if (format === `PNG`) expect(contents.subarray(1, 4).toString()).toBe(`PNG`)
      else expect(JSON.parse(contents.toString()).components).toHaveLength(2)
    }
    await page.context().grantPermissions([`clipboard-read`, `clipboard-write`])
    for (const format of [`SVG`, `JSON`]) {
      await pane.getByRole(`button`, { name: `Copy ${format} to clipboard` }).click()
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toContain(format === `SVG` ? `<svg` : `"components"`)
    }
  })

  test(`a failed SVG drop shows an error banner left of the corner buttons`, async ({
    page,
  }) => {
    // a diagram outside the page's drop zone, which owns drops onto the one inside it
    const diagram = page.locator(`div.binary-phase-diagram`).nth(1)
    await diagram.scrollIntoViewIfNeeded()
    // the card, not its alert live region, which StatusMessage renders without a box
    const banner = diagram.locator(`[role="alert"] .status-message`)
    // re-drop until it lands: the server-rendered diagram has no drop listener until hydration
    await expect(async () => {
      await drop_file(page, diagram, `<svg><unclosed`, `bad.svg`, `image/svg+xml`)
      await expect(banner).toContainText(`Phase diagram file drop failed`, { timeout: 2000 })
    }).toPass({ timeout: EXPECT_TIMEOUT })
    await diagram.hover()
    const [banner_box, buttons_box] = await Promise.all([
      require_bbox(banner, `error banner`),
      require_bbox(diagram.locator(`section.control-buttons`), `corner buttons`),
    ])
    expect(banner_box.x + banner_box.width).toBeLessThan(buttons_box.x)
  })

  // It used to cover the top right corner, so points there had no tooltip. The icons scale with
  // the root font size, past the height of the margin above the plot.
  test(`the button bar sits in the corner above the plot, clear of a strip caption`, async ({
    page,
  }) => {
    const diagrams = page.locator(`div.binary-phase-diagram:has(section.control-buttons)`)
    await expect(diagrams.locator(`.isopleth`).first()).toBeAttached()
    await page.addStyleTag({ content: `:root { font-size: 24px !important }` })
    for (const diagram of await diagrams.all()) {
      const { bar, plot, caption_left, corner_right } = await diagram.evaluate((node) => {
        const rect = (selector: string) =>
          node.querySelector(selector)?.getBoundingClientRect()
        const [svg, area] = [
          rect(`svg.binary-phase-diagram`),
          node.querySelector(`clipPath rect`),
        ]
        if (!svg || !area) throw new Error(`no plot in the diagram`)
        const [left, top, width] = [`x`, `y`, `width`].map((key) =>
          Number(area.getAttribute(key)),
        )
        return {
          bar: rect(`section.control-buttons`),
          plot: { top: svg.top + top, right: svg.left + left + width },
          caption_left: rect(`.isopleth > rect ~ text`)?.left ?? Infinity,
          corner_right: node.getBoundingClientRect().right,
        }
      })
      expect(bar?.width).toBeGreaterThan(50)
      expect(bar?.height).toBeGreaterThan(30)
      expect(bar?.bottom).toBeCloseTo(plot.top, 0)
      if (caption_left < Infinity) {
        expect(bar?.right).toBeCloseTo(plot.right, 0)
        expect(bar?.right).toBeLessThan(caption_left)
      } else {
        // no strip beside the plot: in the diagram's corner, one 1ex inset from its edge
        const inset = corner_right - (bar?.right ?? 0)
        expect(inset).toBeGreaterThan(4)
        expect(inset).toBeLessThan(18)
      }
    }
  })

  // built-in diagrams once had a fake builtin: URL that only the page's own zone understood
  test(`a chip dragged onto any diagram loads there`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 4000 })
    const diagram = page.locator(`.side-by-side .binary-phase-diagram`).first()
    const axis_label = diagram.locator(`g.x-axis`)
    await expect(axis_label).toContainText(`Cu`)
    await page.locator(`.file-item`, { hasText: `Fe-Ni.json` }).dragTo(diagram)
    await expect(axis_label).toContainText(`Ni`)
    await expect(diagram.locator(`[role="alert"] .status-message`)).toHaveCount(0)
  })

  test(`file picker switches diagrams`, async ({ page }) => {
    const { svg } = get_diagram_elements(page)
    const active_file = page.locator(`.file-picker .file-item.active`)
    await expect(active_file).toBeVisible({ timeout: 5000 })
    const initial_active_text = (await active_file.textContent())?.trim()
    // TDB files may not load properly; use an inactive JSON fixture.
    const candidate = page
      .locator(`.file-picker .file-item:not(.active)`)
      .filter({ hasText: /\.json/ })
      .first()
    // the bundled fixtures always include inactive JSON diagrams; a missing one is a loader bug
    await expect(candidate).toBeVisible()
    const filename = (await candidate.textContent())?.trim()
    if (!filename) throw new Error(`Inactive JSON file has no name`)
    await candidate.click()
    await expect(svg.locator(`.phase-regions path`).first()).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await expect(active_file).toContainText(filename.replace(/\.json(?:\.gz)?$/, ``), {
      timeout: 5000,
    })
    expect((await active_file.textContent())?.trim()).not.toBe(initial_active_text)
  })

  test(`tie-line and lever rule in two-phase regions`, async ({ page }) => {
    const { diagram, svg } = get_diagram_elements(page)

    // two-phase regions are labeled with "+"
    const two_phase_label = svg.locator(`.region-labels text`).filter({ hasText: /\+/ })
    await expect(two_phase_label.first()).toBeVisible()

    await svg.scrollIntoViewIfNeeded()
    const box = await require_bbox(svg)
    const tie_line = svg.locator(`.tie-line`)

    // Hover a grid over the plot area (default margins) until a tie-line shows
    const margin = { left: 60, right: 15, top: 25, bottom: 50 }
    const plot_left = box.x + margin.left
    const plot_right = box.x + box.width - margin.right
    const plot_top = box.y + margin.top
    const plot_bottom = box.y + box.height - margin.bottom

    // Scan positions covering α+L (left side) and β+L (right side) regions
    for (const x_frac of [0.1, 0.15, 0.2, 0.7, 0.75, 0.8]) {
      for (const y_frac of [0.3, 0.4, 0.5, 0.6]) {
        const x_pos = plot_left + (plot_right - plot_left) * x_frac
        const y_pos = plot_top + (plot_bottom - plot_top) * y_frac
        await page.mouse.move(x_pos, y_pos)

        if (await tie_line.isVisible()) {
          // Verify tie-line structure (2 lines: white outline + colored, 3 circles: 2 endpoints + cursor)
          expect(await tie_line.locator(`line`).count()).toBe(2)
          expect(await tie_line.locator(`circle`).count()).toBe(3)

          const tooltip = diagram.locator(`.tooltip-container`)
          await expect(tooltip).toBeVisible()
          await expect(tooltip.locator(`.lever`)).toBeVisible()
          await expect(tooltip).toContainText(`Lever rule`)
          return
        }
      }
    }

    throw new Error(`No tie-line found in the two-phase scan positions`)
  })

  // the label obstacles are estimated from character counts: in a real browser, the measured
  // label must clear the inset legend, and hovering the band names it in the plot's tooltip
  test(`temperature band label clears the inset legend and names the band on hover`, async ({
    page,
  }) => {
    const diagram = page
      .locator(`div.binary-phase-diagram`)
      .filter({ has: page.locator(`.temperature-band-label`) })
    await diagram.scrollIntoViewIfNeeded()
    const label = diagram.locator(`.temperature-band-label`)
    const legend = diagram.locator(`.phase-diagram-legend`)
    await expect(label).toHaveText(`not scored`)
    await expect(legend).toBeVisible()
    const [label_box, legend_box] = await Promise.all([
      require_bbox(label),
      require_bbox(legend),
    ])
    const overlaps =
      label_box.x < legend_box.x + legend_box.width &&
      legend_box.x < label_box.x + label_box.width &&
      label_box.y < legend_box.y + legend_box.height &&
      legend_box.y < label_box.y + label_box.height
    expect(overlaps, JSON.stringify({ label_box, legend_box })).toBe(false)
    // just below the label, inside the band (below 800 K)
    await page.mouse.move(
      label_box.x + label_box.width / 2,
      label_box.y + label_box.height + 6,
    )
    await expect(diagram.locator(`.phase-diagram-tooltip .temperature-band`)).toHaveText(
      /not scored: Below 800 K/,
    )
  })
})
