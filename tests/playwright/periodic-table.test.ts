import { format_num } from 'svelte-widgets/format'
import type { ChemicalElement } from '#lib/element/types.ts'
import { ELEM_HEATMAP_KEYS } from '#lib/labels.ts'
import { expect, type Page, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { goto_hydrated, require_bbox, scroll_until_visible } from './helpers.ts'

const element_data: ChemicalElement[] = JSON.parse(
  gunzipSync(
    readFileSync(`${import.meta.dirname}/../../src/lib/element/data.json.gz`),
  ).toString(`utf8`),
)

test.describe(`Periodic Table`, () => {
  // Open the heatmap multiselect dropdown, retrying the click until the options
  // list appears. Under CI contention svelte-widgets may not be hydrated when
  // the first click lands (so it no-ops); re-clicking once interactive opens it.
  // Returns the options list locator. Short inner timeout lets toPass re-click.
  const open_heatmap_select = async (page: Page) => {
    const multiselect = page.locator(`div.multiselect[data-id="heatmap-select"]`)
    await expect(multiselect).toBeVisible({ timeout: 15_000 })
    const option_list = multiselect.getByRole(`listbox`)
    await expect(async () => {
      await multiselect.click({ force: true })
      await expect(option_list).toBeVisible({ timeout: 2000 })
    }).toPass({ timeout: 20_000 })
    return option_list
  }

  test(`keeps tile tracks equal, lazy demos fit their content and color bars inside their insets across widths`, async ({
    page,
  }) => {
    await page.goto(`/periodic-table`)

    const periodic_table = page.locator(`.periodic-table`).first()
    await expect(periodic_table).toBeVisible({ timeout: 20000 })
    await expect(page.getByRole(`button`, { name: /Periodic Table Controls/ })).toBeVisible()

    const tiles = periodic_table.locator(`.element-tile`)
    await expect(tiles.first()).toBeVisible({ timeout: 20000 })
    const n_lanthanide_actinide_placeholders = 2
    expect(await tiles.count()).toBe(element_data.length + n_lanthanide_actinide_placeholders)

    const auto_grid = page.locator(`.table-grid`).first()
    const auto_tables = auto_grid.locator(`.periodic-table`)
    // LazyMount's "loaded" rule was scoped to its own children, so it never matched a demo's
    // root and every loaded demo kept the 500px placeholder height, leaving gaps under short
    // tables. Checked before the width loop below restyles these tables.
    await test.step(`a loaded lazy demo shrinks to its content`, async () => {
      const demo = auto_grid.locator(`.lazy-mount`).first()
      await scroll_until_visible(demo, demo.locator(`.periodic-table`), 20_000)
      // retried: the demo can still be laying out when its table appears
      await expect(async () => {
        const [demo_box, table_box] = await Promise.all([
          require_bbox(demo, `lazy demo`),
          require_bbox(demo.locator(`.periodic-table`), `periodic table`),
        ])
        expect(table_box.height).toBeLessThan(400)
        expect(demo_box.height).toBeCloseTo(table_box.height, 0)
      }).toPass({ timeout: 10_000 })
    })
    await auto_grid.scrollIntoViewIfNeeded()
    await expect(auto_tables.locator(`.colorbar .label`)).toHaveText([
      `Atomic Mass`,
      `Density`,
      `Boiling Point`,
    ])

    for (const width of [120, 200, 480, 1000]) {
      await periodic_table.evaluate((element, next_width) => {
        element.style.width = `${next_width}px`
      }, width)
      const dimensions = await tiles.evaluateAll((elements) =>
        elements.flatMap((tile) => {
          const { width: tile_width, height: tile_height } = tile.getBoundingClientRect()
          return [tile_width, tile_height]
        }),
      )
      expect(Math.max(...dimensions) - Math.min(...dimensions)).toBeLessThan(0.5)

      await auto_tables.evaluateAll((elements, next_width) => {
        for (const element of elements) {
          element.style.width = `${next_width}px`
          element.style.setProperty(`--ptable-min-tile-size`, `0`)
        }
      }, width)
      // Titles, gradients and every tick must fit without clipping or covering element tiles.
      await expect
        .poll(() =>
          auto_tables.locator(`.auto-colorbar-inset`).evaluateAll((insets) =>
            insets.map((inset) => {
              const bounds = inset.getBoundingClientRect()
              return [...inset.querySelectorAll(`.label, .bar, .tick-label`)].every((part) => {
                const box = part.getBoundingClientRect()
                return (
                  box.left > bounds.left - 0.5 &&
                  box.right < bounds.right + 0.5 &&
                  box.top > bounds.top - 0.5 &&
                  box.bottom < bounds.bottom + 0.5
                )
              })
            }),
          ),
        )
        .toEqual([true, true, true])
    }
  })

  test(`split tiles are painted to their edges and hovering one shifts nothing`, async ({
    page,
  }) => {
    await goto_hydrated(page, `/element-tile`)
    const tiles = page.locator(`.element-tile:has(.split-lines)`)
    // the demo mounts as it nears the viewport
    await scroll_until_visible(
      page.getByRole(`heading`, { name: `Multi-value Split Layouts` }),
      tiles.first(),
      20_000,
    )
    await expect(tiles).toHaveCount(5)
    // gap: how far the segments and lines stay off the tile's edges at most
    const layout = () =>
      tiles.evaluateAll((nodes) =>
        nodes.map((tile) => {
          const sides = [`left`, `top`, `right`, `bottom`] as const
          const own = tile.getBoundingClientRect()
          const reach = (selector: string) => {
            const boxes = [...tile.querySelectorAll(selector)].map((part) =>
              part.getBoundingClientRect(),
            )
            return sides.map((side, idx) =>
              Math.abs(
                Math[idx < 2 ? `min` : `max`](...boxes.map((box) => box[side])) - own[side],
              ),
            )
          }
          const symbol = tile.querySelector(`.symbol`)
          if (!symbol) throw new Error(`tile without symbol`)
          return {
            gap: Math.max(...reach(`.segment`), ...reach(`.split-lines`)),
            opacity: getComputedStyle(symbol).opacity,
            symbol_offset: symbol.getBoundingClientRect().left - own.left,
          }
        }),
      )
    const before = await layout()
    for (const { gap } of before) expect(gap).toBeLessThan(0.1)
    expect(before.map(({ opacity }) => opacity)).toEqual([`1`, `0`, `0`, `1`, `1`])
    await tiles.first().hover()
    const outline = await tiles
      .first()
      .evaluate((tile) => getComputedStyle(tile, `::after`).borderTop)
    expect(outline).toMatch(/^1px solid/)
    expect(await layout()).toEqual(before)
    // the symbol returns where small tiles drop their labels or a plot moves it aside
    for (const [idx, style, plot] of [
      [1, `width: 36px`, ``],
      [2, `width: 80px`, `tile-plot`],
    ] as const) {
      await tiles.nth(idx).evaluate(
        (tile, [css, name]) => {
          tile.style.cssText = css
          tile.append(Object.assign(document.createElement(`div`), { className: name }))
        },
        [style, plot] as const,
      )
      await expect(tiles.nth(idx).locator(`.symbol`)).toHaveCSS(`opacity`, `1`)
    }
    await page.emulateMedia({ forcedColors: `active` })
    await expect(tiles.first()).toHaveCSS(`border-top-style`, `solid`)
  })

  // the demos' own insets (split-heatmap color bars, missing-color controls) wrapped into
  // more rows than the three they span at tablet widths, running over the tiles below
  test(`demo insets keep their contents off the tiles`, async ({ page }) => {
    for (const width of [620, 900]) {
      await page.setViewportSize({ width, height: 1000 })
      await goto_hydrated(page, `/periodic-table`)
      // LazyMount mounts each demo as it nears the viewport
      for (const heading of await page.locator(`h2, h3`).all()) {
        await heading.scrollIntoViewIfNeeded()
      }
      const overlaps = await page.locator(`.periodic-table`).evaluateAll((tables) =>
        tables.flatMap((table) => {
          const parts = table.querySelectorAll(
            `.table-inset :is(label, select, code, input, .colorbar)`,
          )
          const tiles = [...table.querySelectorAll(`.element-tile`)].map(
            (tile) =>
              [tile.textContent?.trim().slice(0, 3), tile.getBoundingClientRect()] as const,
          )
          return [...parts].flatMap((part) => {
            const box = part.getBoundingClientRect()
            return tiles
              .filter(
                ([, tile]) =>
                  box.width > 0 &&
                  box.left < tile.right - 1 &&
                  box.right > tile.left + 1 &&
                  box.top < tile.bottom - 1 &&
                  box.bottom > tile.top + 1,
              )
              .map(([symbol]) => `${part.textContent?.trim().slice(0, 20)} on ${symbol}`)
          })
        }),
      )
      expect(overlaps, `at ${width}px`).toEqual([])
    }
  })

  // span.value used to out-specify the multi-value rules, so long labels (H density
  // 0.0000899) never shrank and spilled past the tile edge
  test(`multi-value labels stay inside their tiles across widths`, async ({ page }) => {
    // the multi-value demo is a LazyMount below the default 720px fold, so open it in view
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`/periodic-table`)
    const labels = page.locator(`.multi-value`)
    await expect(labels.first()).toBeVisible({ timeout: 20000 })
    await expect(labels.filter({ hasText: /^0\.0000899$/ })).toHaveCount(1)
    for (const width of [1280, 900]) {
      await page.setViewportSize({ width, height: 900 })
      const overflowing = await labels.evaluateAll((nodes) =>
        nodes.flatMap((node) => {
          const rect = node.getBoundingClientRect()
          const tile = node.closest(`.element-tile`)?.getBoundingClientRect()
          if (!tile || rect.width === 0) return []
          const overflow = Math.max(
            tile.left - rect.left,
            rect.right - tile.right,
            tile.top - rect.top,
            rect.bottom - tile.bottom,
          )
          return overflow > 0.5
            ? [`${node.textContent?.trim()} by ${overflow.toFixed(1)}px`]
            : []
        }),
      )
      expect(overflowing, `width ${width}`).toEqual([])
    }
  })

  // A caller's height narrows the table to its shape: the rows used to squeeze under 98px
  // square tiles, stacking each period over the next. Unsized, it still fills the width, in
  // flex and grid parents too (they size an aspect-ratio box to its contained, 0 content).
  for (const parent_display of [`block`, `flex`, `flex; flex-direction: column`, `grid`]) {
    test(`an explicit height fits the table without overlapping tiles in a ${parent_display} parent`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1400, height: 900 })
      await page.goto(`/periodic-table`)
      const table = page.locator(`.periodic-table`).first()
      await expect(table.locator(`[data-element-symbol="Fe"]`)).toBeVisible({
        timeout: 20_000,
      })
      const sizes = await table.evaluate(async (element: HTMLElement, display: string) => {
        const wrapper = document.createElement(`div`)
        wrapper.style.cssText = `width: 1000px; display: ${display}`
        element.before(wrapper)
        wrapper.append(element)
        const box = (sel: string) => {
          const tile = element.querySelector(`[data-element-symbol="${sel}"]`)
          return tile?.getBoundingClientRect() ?? new DOMRect()
        }
        const measure = async (height: string) => {
          element.style.height = height
          await new Promise((resolve) => requestAnimationFrame(resolve))
          const { width, height: box_height, bottom } = element.getBoundingClientRect()
          return {
            size: [Math.round(width), Math.round(box_height)],
            // Ru sits below Fe, Lr closes the f-block rows: neither spills past its neighbor
            period_overlap: Math.round(box(`Fe`).bottom - box(`Ru`).top),
            spill: Math.round(box(`Lr`).bottom - bottom),
            square: Math.round(box(`Fe`).width) === Math.round(box(`Fe`).height),
          }
        }
        return [await measure(``), await measure(`400px`)]
      }, parent_display)
      expect(sizes[0]).toMatchObject({ size: [1000, 528], square: true })
      expect(sizes[1].size[1]).toBe(400)
      expect(sizes[1].size[0]).toBeLessThan(800)
      for (const { period_overlap, spill, square } of sizes) {
        expect(period_overlap).toBeLessThan(0)
        expect(spill).toBeLessThanOrEqual(0)
        expect(square).toBe(true)
      }
    })
  }

  // A custom inset taller than periods 1–3 must overlay the slot, not stretch those rows
  // (which would open gaps between H/Li/Na and leave period-4 tiles a different size).
  test(`a tall inset does not stretch element-tile rows`, async ({ page }) => {
    expect((await page.goto(`/plot/color-scales`))?.status()).toBe(200)
    const table = page.locator(`.periodic-table`).first()
    await expect(table).toBeVisible({ timeout: 20_000 })
    const tile = (symbol: string) => table.locator(`[data-element-symbol="${symbol}"]`)
    await expect(tile(`H`)).toBeVisible({ timeout: 20_000 })

    const row_gap = async (above: string, below: string) => {
      const [upper, lower] = await Promise.all([
        tile(above).evaluate((element) => element.getBoundingClientRect().bottom),
        tile(below).evaluate((element) => element.getBoundingClientRect().top),
      ])
      return lower - upper
    }
    expect(Math.abs((await row_gap(`H`, `Li`)) - (await row_gap(`K`, `Rb`)))).toBeLessThan(1)

    const heights = await table
      .locator(`.element-tile`)
      .evaluateAll((elements) =>
        elements.map((element) => element.getBoundingClientRect().height),
      )
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.5)

    const inset = table.locator(`.table-inset`)
    const [inset_box, h_box, sc_box] = await Promise.all(
      [inset, tile(`H`), tile(`Sc`)].map((locator) => require_bbox(locator)),
    )
    expect(Math.abs(inset_box.y - h_box.y)).toBeLessThan(2)
    expect(inset_box.y + inset_box.height).toBeLessThanOrEqual(sc_box.y + 2)

    const tick_bottom = await table
      .locator(`.colorbar .tick-label`)
      .evaluateAll((ticks) =>
        Math.max(...ticks.map((tick) => tick.getBoundingClientRect().bottom)),
      )
    expect(sc_box.y - tick_bottom).toBeGreaterThan(8)

    // Scale bar must span the inset hole, not shrink to the color-scale chip (~14em).
    const scale_box = await require_bbox(table.locator(`section > .colorbar`))
    expect(scale_box.width).toBeGreaterThan(inset_box.width * 0.7)
  })

  test.describe(`tooltips`, () => {
    // Configure retries for tooltip tests which can be timing-sensitive
    test.describe.configure({ retries: 2 })

    // The default tooltip runs first: selecting a heatmap changes tile and tooltip content
    test(`default tooltip follows the hovered element; heatmap selection shows values and custom tooltip`, async ({
      page,
    }) => {
      await page.goto(`/periodic-table`)

      const table = page.locator(`.periodic-table`).first()
      const tile = (symbol: string) => table.locator(`[data-element-symbol="${symbol}"]`)
      const tooltip = table.locator(`.plot-tooltip`)
      // A hover before hydration needs another mouseenter. Re-arm it between attempts.
      const hover = async (symbol: string, name = ` ${symbol} `) => {
        await expect(async () => {
          await page.mouse.move(0, 0)
          await tile(symbol).hover({ force: true })
          await expect(tooltip).toBeVisible({ timeout: 2000 })
          await expect(tooltip).toContainText(name, { timeout: 2000 })
        }).toPass({ timeout: 15_000 })
      }

      await test.step(`default tooltip content follows the hovered element`, async () => {
        await hover(`H`, `Hydrogen`)
        await expect(tooltip).toContainText(`H • 1`)
        const initial_box = await require_bbox(tooltip)

        // At the right edge, "Ne • 10" used to wrap onto a third line.
        await hover(`Ne`, `Neon`)
        await expect(tooltip).toContainText(`Ne • 10`)
        const new_box = await require_bbox(tooltip)

        expect(new_box.x).not.toBe(initial_box.x)
        expect(new_box.height).toBeCloseTo(initial_box.height, 0) // same two lines
      })

      await test.step(`tooltip is clamped to a clipping table's padding box`, async () => {
        // Distances past the padding box and below the hovered tile.
        const tooltip_overshoot = async (symbol: string) => {
          await hover(symbol)
          return table.evaluate((root: HTMLElement, sym) => {
            const tip = root.querySelector(`.plot-tooltip`)?.getBoundingClientRect()
            const tile_box = root
              .querySelector(`[data-element-symbol="${sym}"]`)
              ?.getBoundingClientRect()
            if (!tip || !tile_box) throw new Error(`no tooltip or tile for ${sym}`)
            const box = root.getBoundingClientRect()
            const [left, top] = [box.left + root.clientLeft, box.top + root.clientTop]
            return {
              left: left - tip.left,
              top: top - tip.top,
              right: tip.right - (left + root.clientWidth),
              bottom: tip.bottom - (top + root.clientHeight),
              below_tile: tip.top - tile_box.bottom,
            }
          }, symbol)
        }
        // bottom row, right and left column: below or beside these the table ends
        const edge_tiles = [`Lr`, `Og`, `Fr`] as const
        // unclipped, the tooltip hangs below the last row and past the side columns
        for (const symbol of edge_tiles) {
          const { left, right, bottom } = await tooltip_overshoot(symbol)
          expect(Math.max(left, right, bottom), symbol).toBeGreaterThan(5)
        }

        // a border moves the clip box in from the border box the clamp once measured
        await table.evaluate((root: HTMLElement) => {
          root.style.overflow = `hidden`
          root.style.border = `12px solid`
        })
        for (const symbol of edge_tiles) {
          const { below_tile, ...sides } = await tooltip_overshoot(symbol)
          for (const [side, overshoot] of Object.entries(sides)) {
            expect(overshoot, `${symbol} tooltip past the ${side} edge`).toBeLessThan(1)
          }
          // no room below the last row: the tooltip flips above its tile
          if (symbol === `Lr`) expect(below_tile).toBeLessThan(0)
          else expect(below_tile).toBeCloseTo(8, 0)
        }
        await table.evaluate((root: HTMLElement) => {
          root.style.overflow = ``
          root.style.border = ``
        })
      })

      await test.step(`selected heatmap values and custom tooltip`, async () => {
        const option_list = await open_heatmap_select(page)
        const first_option = option_list.locator(`li`).first()
        await expect(first_option).toContainText(/atomic.*mass/i)
        await first_option.click()

        const first_heatmap_key = ELEM_HEATMAP_KEYS[0]
        const hydrogen = element_data.find(({ symbol }) => symbol === `H`)
        if (!first_heatmap_key || !hydrogen) throw new Error(`Missing atomic mass test data`)
        const heatmap_value = hydrogen[first_heatmap_key]
        if (typeof heatmap_value !== `number`)
          throw new TypeError(`Hydrogen atomic mass is not numeric`)
        await expect(tile(hydrogen.symbol)).toContainText(format_num(heatmap_value))

        await page.mouse.click(10, 10)
        await expect(option_list).not.toBeVisible()

        await hover(`C`, `Carbon`)
        await expect(tooltip).toContainText(`C • 6`)
        await expect(tooltip).toContainText(/Position:|Column|Row/)
        await expect(tooltip).toContainText(/Range:|Min|Max/)

        const hydrogen_tile = tile(hydrogen.symbol)
        await hydrogen_tile.evaluate((node) => (node.style.width = `30px`))
        await expect(hydrogen_tile.locator(`.value`)).toBeHidden()
        await hydrogen_tile.evaluate((node) =>
          node.style.setProperty(`--elem-small-value-display`, `block`),
        )
        await expect(hydrogen_tile.locator(`.value`)).toBeVisible()
      })
    })
  })
})

// Page ink once was the border color: 1.1:1 on the dark transition metals of a light page
test(`a hovered tile stands out from a light page and its neighbors`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: `light` })
  await goto_hydrated(page, `/periodic-table`)
  for (const element of [`Fe`, `K`, `O`, `Eu`]) {
    const tile = page.locator(`.periodic-table [data-element-symbol=${element}]`).first()
    await tile.hover()
    const contrast = await tile.evaluate((node) => {
      const canvas = document.createElement(`canvas`).getContext(`2d`)
      const luminance = (color: string): number => {
        if (!canvas) throw new Error(`no 2D canvas`)
        canvas.fillStyle = color
        canvas.fillRect(0, 0, 1, 1)
        const [red, green, blue] = [...canvas.getImageData(0, 0, 1, 1).data].map(
          (value) => (value / 255) ** 2.2,
        )
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05
      }
      const ratio = (color_1: string, color_2: string): number => {
        const quotient = luminance(color_1) / luminance(color_2)
        return Math.max(quotient, 1 / quotient)
      }
      const { backgroundColor, backgroundImage, color } = getComputedStyle(node)
      const outline = node.querySelector(`.outline`)
      if (!outline) throw new Error(`hovered tile without outline`)
      const { borderTopColor } = getComputedStyle(outline)
      const lit = /gradient\((?<lit>.*?\))/.exec(backgroundImage)?.groups?.lit ?? ``
      return {
        edge_page: ratio(borderTopColor, `white`),
        edge_fill: ratio(borderTopColor, lit),
        label: ratio(color, lit),
        lit: ratio(lit, backgroundColor),
      }
    })
    expect(contrast.edge_page, element).toBeGreaterThan(10)
    expect(contrast.edge_fill, element).toBeGreaterThan(2)
    expect(contrast.label, element).toBeGreaterThan(4)
    // only O's bright orange is told apart by its edge alone
    if (element !== `O`) expect(contrast.lit, element).toBeGreaterThan(1.1)
  }
})

test(`periodic-table settings update rendered styles and reset each section`, async ({
  page,
}) => {
  await goto_hydrated(page, `/periodic-table`)
  await page.getByRole(`button`, { name: `Periodic Table Controls`, exact: true }).click()
  const controls = page.locator(`.controls-grid`)
  const css_value = (property: string) =>
    page.evaluate(
      (css_property) =>
        getComputedStyle(document.documentElement).getPropertyValue(css_property).trim(),
      property,
    )
  for (const [key, value, property, expected] of [
    [`tile_gap`, `1cqw`, `--ptable-gap`, `1cqw`],
    [`tile_border_radius`, `3`, `--elem-tile-border-radius`, `3pt`],
    [`inner_transition_offset`, `1`, `--ptable-inner-transition-offset`, `1`],
    [`tile_transition_duration`, `0.8`, `--elem-tile-transition-duration`, `0.8s`],
    [`hover_border_width`, `3`, `--elem-tile-hover-border-width`, `3px`],
    [`symbol_font_size`, `50`, `--elem-symbol-font-size`, `50cqw`],
    [`number_font_size`, `30`, `--elem-number-font-size`, `30cqw`],
    [`name_font_size`, `20`, `--elem-name-font-size`, `20cqw`],
    [`value_font_size`, `24`, `--elem-value-font-size`, `24cqw`],
    [`symbol_font_weight`, `700`, `--elem-symbol-font-weight`, `700`],
    [`number_font_weight`, `600`, `--elem-number-font-weight`, `600`],
    [`tooltip_font_size`, `18`, `--plot-tooltip-font-size`, `18px`],
    [`tooltip_border_radius`, `12`, `--plot-tooltip-border-radius`, `12px`],
    [`tooltip_padding`, `8px 12px`, `--plot-tooltip-padding`, `8px 12px`],
    [`tooltip_line_height`, `1.5`, `--plot-tooltip-line-height`, `1.5`],
  ]) {
    const row = controls.locator(`[data-key="${key}"]`)
    const input = row.locator(`input:not([type=range])`)
    const original = await input.inputValue()
    const original_css = await css_value(property)
    await input.fill(value)
    await expect.poll(() => css_value(property)).toBe(expected)
    const range = row.locator(`input[type=range]`)
    if (await range.count()) await expect(range).toHaveValue(value)
    await row.getByRole(`button`, { name: /^Reset/ }).click()
    await expect(input).toHaveValue(original)
    await expect.poll(() => css_value(property)).toBe(original_css)
  }
  const table = page.locator(`.periodic-table`).first()
  // tiles fade to a new color over 0.4 s, which 20 changes would sit through
  await page.addStyleTag({ content: `.element-tile { transition: none !important; }` })
  for (const row of await controls.locator(`.category-colors label[data-key]`).all()) {
    const category = await row.getAttribute(`data-key`)
    const tiles = table.locator(`[data-category="${category}"]`)
    const original = await tiles
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor)
    await row.locator(`input`).fill(`#123456`)
    await expect(tiles.first()).toHaveCSS(`background-color`, `rgb(18, 52, 86)`)
    await row.getByRole(`button`, { name: /^Reset/ }).click()
    await expect(tiles.first()).toHaveCSS(`background-color`, original)
  }
  // the gap is the tiles' margins, sized by the table's own width
  const tile = table.locator(`.element-tile`).first()
  const original_margin = await tile.evaluate((element) => getComputedStyle(element).margin)
  await controls.locator(`[data-key="tile_gap"] input`).fill(`1cqw`)
  await expect
    .poll(() => tile.evaluate((element) => getComputedStyle(element).margin))
    .not.toBe(original_margin)
  await controls
    .getByRole(`button`, { name: `Reset element tiles to defaults`, exact: true })
    .click()
  await expect(tile).toHaveCSS(`margin`, original_margin)

  const automatic = controls.getByRole(`checkbox`, { name: `Automatic font contrast` })
  const font_color = controls.getByLabel(`Tile font color`, { exact: true })
  // picking a color turns automatic contrast off; the swatch is never disabled
  await expect(automatic).toBeChecked()
  await expect(font_color).toBeEnabled()
  await font_color.fill(`#ff0000`)
  await expect(automatic).not.toBeChecked()
  await expect(table.locator(`[data-element-symbol="H"]`)).toHaveCSS(`color`, `rgb(255, 0, 0)`)
  await controls
    .getByRole(`button`, { name: `Reset element tiles to defaults`, exact: true })
    .click()
  await expect(automatic).toBeChecked()
  await expect(font_color).toHaveValue(`#ffffff`)

  const alignment = controls.locator(`[data-key="tooltip_text_align"] select`)
  await alignment.selectOption(`left`)
  await expect.poll(() => css_value(`--plot-tooltip-text-align`)).toBe(`left`)
  const background = controls.locator(`[data-key="tooltip_bg_color"] input`)
  await background.fill(`#123456`)
  await expect.poll(() => css_value(`--plot-tooltip-bg`)).toBe(`#123456`)
  await controls
    .getByRole(`button`, { name: `Reset tooltip to defaults`, exact: true })
    .click()
  await expect(alignment).toHaveValue(`center`)
  await expect(background).toHaveValue(`#000000`)
})
