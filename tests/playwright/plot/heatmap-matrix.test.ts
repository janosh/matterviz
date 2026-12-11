import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test(`settings align fields and rows at different pane widths, exports download filtered data`, async ({
  page,
}) => {
  await page.goto(`/plot/heatmap-matrix`, { waitUntil: `networkidle` })
  await page.locator(`.heatmap-matrix-controls-toggle`).first().click({ force: true })
  const pane = page.locator(`.heatmap-controls`).first()
  for (const pane_width of [320, 440]) {
    await pane.evaluate((node, width) => {
      node.style.width = `${width}px`
    }, pane_width)
    const layout = await pane.evaluate((node) => {
      const section = node.querySelector(`.settings-section.grid`)
      if (!section) throw new Error(`Missing heatmap settings grid`)
      const fields = [...node.querySelectorAll(`select, input:not([type])`)]
      const rows = [...section.children]
      // packed checkbox rows share a grid line, so the rhythm is between lines, not rows
      const line_bounds = new Map<number, [number, number]>()
      for (const { top, bottom } of rows.map((row) => row.getBoundingClientRect())) {
        const [line_top, line_bottom] = line_bounds.get(Math.round(top)) ?? [top, bottom]
        line_bounds.set(Math.round(top), [
          Math.min(line_top, top),
          Math.max(line_bottom, bottom),
        ])
      }
      const lines = [...line_bounds.values()].toSorted(([top_a], [top_b]) => top_a - top_b)
      return {
        fields: fields.map((field) => {
          const { left, width, height } = field.getBoundingClientRect()
          return { left, width, height, font: getComputedStyle(field).fontSize }
        }),
        row_gaps: lines.slice(1).map(([top], idx) => top - lines[idx][1]),
        expected_gap: Number(getComputedStyle(section).rowGap.replace(`px`, ``)),
        custom_rows: rows.slice(-2).map((row) => row.querySelector(`span`)?.textContent),
      }
    })
    expect(layout.fields).toHaveLength(7)
    for (const field of layout.fields) expect(field).toEqual(layout.fields[0])
    expect(layout.custom_rows).toEqual([`Ordering`, `Hide empty`])
    expect(layout.expected_gap).toBeGreaterThan(0)
    for (const gap of layout.row_gaps) expect(gap).toBeCloseTo(layout.expected_gap, 1)
  }

  await pane.getByPlaceholder(`Filter labels/keys`).fill(`Co`)
  await expect(page.locator(`.heatmap`).first().locator(`.cell`)).toHaveCount(1)
  // the export pane sits beside the controls toggle in the same hover chrome
  await page.locator(`.heatmap .export-toggle`).first().click({ force: true })
  const export_pane = page.locator(`.export-pane.pane-open`)
  await export_pane
    .getByRole(`textbox`, { name: `File name`, exact: true })
    .fill(`element-differences`)
  for (const format of [`csv`, `json`]) {
    const downloaded = page.waitForEvent(`download`)
    await export_pane
      .getByRole(`button`, { name: `Download ${format.toUpperCase()}`, exact: true })
      .click()
    const file = await downloaded
    expect(file.suggestedFilename()).toBe(`element-differences.${format}`)
    const file_path = await file.path()
    if (!file_path) throw new Error(`No downloaded ${format} file`)
    const content = await readFile(file_path, `utf8`)
    if (format === `csv`) expect(content).toBe(`y_key,Co\nCo,0`)
    else expect(JSON.parse(content)).toEqual([{ y_key: `Co`, Co: 0 }])
  }
})

test(`domain and normalization changes recolor cells without per-cell animations`, async ({
  page,
}) => {
  // tall enough for the whole grid to fit its 70vh scroll box, so every cell mounts
  await page.setViewportSize({ width: 1400, height: 1300 })
  await page.goto(`/plot/heatmap-matrix`, { waitUntil: `networkidle` })
  const cells = page.locator(`.heatmap`).first().locator(`.cell`)
  await expect(cells).toHaveCount(10_000)
  // pane contents mount on first open
  await page.locator(`button.heatmap-matrix-controls-toggle`).first().click({ force: true })
  for (const [option, values] of [
    [`robust`, [`robust`, `auto`]],
    [`log`, [`log`, `linear`]],
  ]) {
    const select = page.locator(`select:has(option[value="${option}"])`).first()
    for (const value of values) {
      await select.selectOption(value, { force: true })
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      )
      const state = await cells.evaluateAll((nodes) => ({
        animations: nodes.reduce((total, node) => total + node.getAnimations().length, 0),
        colors_match: nodes.every((node) => {
          const color = (node as HTMLElement).style.backgroundColor
          return (
            getComputedStyle(node).backgroundColor ===
            (color === `transparent` ? `rgba(0, 0, 0, 0)` : color)
          )
        }),
      }))
      expect(state).toEqual({ animations: 0, colors_match: true })
      // Log endpoints such as 0.001 need more background padding than short linear ticks.
      const colorbar = page.locator(`.heatmap .colorbar`).first()
      const contained = await colorbar.evaluate((node) => {
        const bounds = node.getBoundingClientRect()
        const ticks = [...node.querySelectorAll(`.tick-label`)].map((tick) =>
          tick.getBoundingClientRect(),
        )
        // no ticks at all would pass every() vacuously
        return (
          ticks.length > 0 &&
          ticks.every(({ left, right }) => left >= bounds.left && right <= bounds.right)
        )
      })
      expect(contained).toBe(true)
    }
  }
})

test(`electronegativity colorbar retains fitting ticks and thins only crowded labels`, async ({
  page,
}) => {
  await page.goto(`/plot/heatmap-matrix`, { waitUntil: `networkidle` })
  const colorbar = page.locator(`.heatmap .colorbar`).first()
  const bar = colorbar.locator(`.bar`)
  const labels = bar.locator(`.tick-label`)
  const expected = [`0`, `0.5`, `1`, `1.5`, `2`, `2.5`, `3`, `3.5`]
  await expect(labels).toHaveText(expected)
  // the bar stands beside the matrix, so its labels stack bottom (0) to top (3.5)
  for (const height of [50, 167]) {
    await bar.evaluate((node, bar_height) => {
      node.style.height = `${bar_height}px`
    }, height)
    if (height === 167) await expect(labels).toHaveText(expected)
    else await expect.poll(() => labels.count()).toBeLessThan(expected.length)
    await expect(labels.first()).toHaveText(`0`)
    await expect(labels.last()).toHaveText(`3.5`)
    const bounds = await labels.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { top, bottom } = node.getBoundingClientRect()
        return { top, bottom }
      }),
    )
    for (let idx = 1; idx < bounds.length; idx++) {
      expect(bounds[idx].bottom).toBeLessThanOrEqual(bounds[idx - 1].top)
    }
  }
})

// tile_size is only a minimum (tiles stretch to fill the width), so text sizes follow the rendered
// tile, and the color bar sits in the column reserved beside the grid, not on its cells
test(`labels follow the rendered tile size and the color bar sits beside the grid`, async ({
  page,
}) => {
  await page.goto(`/plot/heatmap-matrix`, { waitUntil: `networkidle` })
  // LazyMount renders the 20x20 demo once it nears the viewport
  await page
    .getByRole(`heading`, { name: `Symmetric Subset with Custom Tooltip` })
    .scrollIntoViewIfNeeded()
  const heatmaps = page.locator(`.heatmap.color-bar-right`)
  await expect.poll(() => heatmaps.count()).toBeGreaterThanOrEqual(2)
  for (const heatmap of await heatmaps.all()) {
    const layout = await heatmap.evaluate((node) => {
      const rect = (selector: string) => node.querySelector(selector)?.getBoundingClientRect()
      const edges = (selector: string) =>
        [...node.querySelectorAll(selector)].map((el) => el.getBoundingClientRect())
      const ticks = edges(`.color-bar .tick-label`).filter(({ height }) => height > 0)
      const [export_btn, gear] = edges(`.header-controls > button`)
      // labels sized by a label_style font-size are left out
      const label = node.querySelector(`.x-label:not([style*="font-size"])`)
      return {
        grid: rect(`.grid`),
        bar: rect(`.color-bar .bar`),
        heatmap_right: node.getBoundingClientRect().right,
        ticks_top: Math.min(...ticks.map(({ top }) => top)),
        ticks_right: Math.max(...ticks.map(({ right }) => right)),
        toolbar_bottom: rect(`.header-controls`)?.bottom ?? NaN,
        icon_gap: (gear?.left ?? NaN) - (export_btn?.right ?? NaN),
        cell_width: rect(`.cell`)?.width ?? NaN,
        label_px: label ? Number(getComputedStyle(label).fontSize.replace(`px`, ``)) : NaN,
      }
    })
    const { grid, bar } = layout
    if (!grid || !bar) throw new Error(`heatmap lacks its grid or color bar`)
    // a vertical bar right of the tiles, ending with them, its tick labels inside the heatmap
    // and clear of the corner toolbar, whose two buttons sit side by side
    expect(bar.height).toBeGreaterThan(bar.width)
    expect(bar.left).toBeGreaterThan(grid.right)
    expect(Math.abs(bar.bottom - grid.bottom)).toBeLessThan(1)
    expect(layout.ticks_right).toBeLessThanOrEqual(layout.heatmap_right)
    expect(layout.ticks_top).toBeGreaterThanOrEqual(layout.toolbar_bottom)
    expect(layout.icon_gap).toBeGreaterThanOrEqual(0)
    expect(layout.icon_gap).toBeLessThan(10)
    // clamp(10px, tile * 0.5, 14px). The CSS estimates the tile as width / (n_cols + 1), within
    // 0.5px of the rendered cell here, while the old min-tile_size sizing was 2px off
    const expected_px = Math.min(14, Math.max(10, layout.cell_width * 0.5))
    if (!Number.isNaN(layout.label_px)) {
      expect(Math.abs(layout.label_px - expected_px)).toBeLessThan(1)
    }
  }

  // The longest value spans 95% of a tile at 0.6em per character (up to 20px): it fits unclipped
  // in the ~32px tiles of the 20x20 demo at this width and hides below 8px (the 6px element matrix)
  await page.setViewportSize({ width: 1800, height: 900 })
  await page.reload({ waitUntil: `networkidle` })
  await page
    .getByRole(`heading`, { name: `Symmetric Subset with Custom Tooltip` })
    .scrollIntoViewIfNeeded()
  await expect.poll(() => heatmaps.count()).toBeGreaterThanOrEqual(2)
  for (const [idx, hidden] of [
    [0, true],
    [1, false],
  ] as const) {
    await page.locator(`.heatmap-matrix-controls-toggle`).nth(idx).click({ force: true })
    await page.locator(`.heatmap-controls`).nth(idx).getByLabel(`Values`).check()
    const values = await heatmaps.nth(idx).evaluate((node) => {
      const cells = [...node.querySelectorAll(`.cell-value`)]
      return {
        cell_width: node.querySelector(`.cell`)?.getBoundingClientRect().width ?? NaN,
        value_chars: Number(
          node
            .querySelector<HTMLElement>(`:scope > .matrix-area > .grid`)
            ?.style.getPropertyValue(`--value-chars`),
        ),
        font_px: [...new Set(cells.map((el) => getComputedStyle(el).fontSize))],
        clipped: cells.filter((el) => el.scrollWidth > el.clientWidth).length,
        count: cells.length,
      }
    })
    expect(values.count).toBeGreaterThan(0)
    const value_px = Math.min(20, (values.cell_width * 0.95) / (0.6 * values.value_chars))
    expect(value_px < 8).toBe(hidden)
    if (hidden) expect(values.font_px).toEqual([`0px`])
    else {
      expect(values.font_px).toHaveLength(1)
      expect(Number(values.font_px[0].replace(`px`, ``))).toBeCloseTo(value_px, 0)
      expect(values.clipped).toBe(0)
    }
  }
})

// The element matrix is ~103x103, past the cell count where `virtual` turns on by itself. Windowing is measured from real
// layout, so it can only be exercised in a browser.
test.describe(`HeatmapMatrix virtualization`, () => {
  const matrix = `.scroll-container .heatmap .matrix-area > .grid`

  // Coverage, not just cell count: a window that is too small still renders a tidy block of
  // cells, it just leaves visible grid area blank. Measuring how far the rendered cells reach
  // is what catches that — the stride is tile size plus gap, and a `0px` gap once fell back
  // to 12px, shrinking the window to a third of the visible columns.
  const coverage = (page: Page) =>
    page.evaluate((selector) => {
      const grid = document.querySelector(selector)
      if (!grid) throw new Error(`no matrix found for ${selector}`)
      const cells = [...grid.querySelectorAll<HTMLElement>(`.cell[data-x][data-y]`)]
      if (cells.length === 0) throw new Error(`matrix rendered no cells`)
      const view = grid.getBoundingClientRect()
      const rects = cells.map((cell) => cell.getBoundingClientRect())
      const x_values = cells.map((cell) => Number(cell.dataset.x))
      return {
        // how far right/down the rendered block reaches, relative to the visible area
        covered_right: Math.max(...rects.map((rect) => rect.right)) - view.left,
        covered_bottom: Math.max(...rects.map((rect) => rect.bottom)) - view.top,
        view_width: view.width,
        view_height: view.height,
        content_width: grid.scrollWidth,
        min_x: Math.min(...x_values),
        max_x: Math.max(...x_values),
      }
    }, matrix)

  test(`covers the visible area when the matrix overflows`, async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 800 })
    await page.goto(`/plot/heatmap-matrix`, { waitUntil: `load` })
    await page.locator(matrix).scrollIntoViewIfNeeded()
    await expect(page.locator(`${matrix} .cell[data-x][data-y]`).first()).toBeVisible()
    // Wait for the measured window itself, not an arbitrary cell count or timeout.
    await expect
      .poll(async () => {
        const measured = await coverage(page)
        return {
          uncovered_right: Math.max(0, measured.view_width - measured.covered_right),
          uncovered_bottom: Math.max(0, measured.view_height - measured.covered_bottom),
        }
      })
      .toEqual({ uncovered_right: 0, uncovered_bottom: 0 })

    const before = await coverage(page)
    expect(before.content_width).toBeGreaterThan(before.view_width) // precondition: overflows
    expect(before.covered_right).toBeGreaterThanOrEqual(before.view_width)
    expect(before.covered_bottom).toBeGreaterThanOrEqual(before.view_height)
    expect(before.min_x).toBe(0)

    await page.evaluate((selector) => {
      const grid = document.querySelector(selector)
      if (grid) grid.scrollLeft = 300
    }, matrix)
    await expect.poll(async () => (await coverage(page)).min_x).toBeGreaterThan(before.min_x)

    const after = await coverage(page)
    expect(after.min_x).toBeGreaterThan(before.min_x) // window tracked the scroll
    expect(after.max_x).toBeGreaterThan(before.max_x)
  })
})
