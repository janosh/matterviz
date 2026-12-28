import { expect, test, type Locator, type Page, type Request } from '@playwright/test'
import { readdirSync } from 'node:fs'
import { audit_a11y, type A11yRule } from 'svelte-widgets/a11y'
import { goto_hydrated } from './helpers.ts'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } })

const demo_routes = readdirSync(`src/routes`, { recursive: true, encoding: `utf8` })
  .filter((path) => /\+page\.(?:md|svelte)$/.test(path) && !/^test\b|\[/.test(path))
  .map((path) => {
    const folders = path.split(/[\\/]/).slice(0, -1)
    return `/${folders.filter((folder) => !folder.startsWith(`(`)).join(`/`)}`
  })

// A JSON row's keys and values sit inside the row, which is the finger-sized target.
// Switched-off legend entries look disabled, which contrast exempts.
// Values of a split element tile lie on its colored segments, siblings the audit can't see.
const ignore = `.json-node .json-node *, .is-hidden, .multi-value`
const visual_rules = (page: Page, ...rules: A11yRule[]) =>
  page.evaluate(audit_a11y, { ignore, rules })

// Demos below the fold mount once they are near the screen. Looks for the next one each time, as
// data arriving meanwhile adds demos, which shifts the others' positions.
const mount_lazy_demos = async (page: Page) => {
  const pending = page.locator(`.lazy-mount > [data-lazy-placeholder]`)
  await page.waitForLoadState(`networkidle`)
  // that state is reached once per page, so requests from here on are counted
  const loading = new Set<Request>()
  page.on(`request`, (request) => loading.add(request))
  page.on(`requestfinished`, (request) => loading.delete(request))
  page.on(`requestfailed`, (request) => loading.delete(request))
  let quiet_checks = 0 // in a row, as data takes a moment to become demos
  const scroll_to_next = async () => {
    await pending.evaluateAll(([next]) => next?.scrollIntoView({ block: `center` }))
    quiet_checks = loading.size || (await pending.count()) ? 0 : quiet_checks + 1
    return quiet_checks
  }
  await expect.poll(scroll_to_next, { timeout: 60_000, intervals: [50] }).toBeGreaterThan(5)
}

for (const route of demo_routes) {
  test(`${route} suits a phone and has readable text in both color schemes`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: `light`, reducedMotion: `reduce` })
    const response = await goto_hydrated(page, route)
    expect(response?.ok(), `an error page would pass`).toBe(true)
    await mount_lazy_demos(page)
    // A check while colors still fade over from the other scheme would see neither scheme
    await page.addStyleTag({ content: `*, ::before, ::after { transition: none !important }` })
    // polled: text fades in and scripts pick some colors
    const contrast = () => visual_rules(page, `contrast`)
    await expect.soft.poll(contrast, `light`).toEqual([])
    expect.soft(await visual_rules(page, `target-size`, `field-font`)).toEqual([])
    const sideways_scroll = await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement
      return scrollWidth - clientWidth
    })
    expect.soft(sideways_scroll, `page wider than the phone`).toBe(0)
    // the browser's own button gray hardly differs from the light page's
    const unstyled = await page.locator(`button:visible`).evaluateAll((buttons) => {
      const probe = document.createElement(`i`)
      document.body.append(probe)
      probe.style.backgroundColor = `buttonface`
      const { backgroundColor: browser_gray } = getComputedStyle(probe)
      probe.remove()
      return buttons
        .filter((button) => getComputedStyle(button).backgroundColor === browser_gray)
        .map((button) => button.outerHTML.slice(0, 120))
    })
    expect.soft(unstyled).toEqual([])
    await page.emulateMedia({ colorScheme: `dark` })
    // else the first look still sees the light theme, and passes
    await page.waitForFunction(
      () => getComputedStyle(document.documentElement).colorScheme === `dark`,
    )
    await expect.soft.poll(contrast, `dark`).toEqual([])
  })
}

test(`phone text, headings and chips are evenly spaced`, async ({ page }) => {
  await goto_hydrated(page, `/`)
  await expect(page.locator(`main > p`).first()).toHaveCSS(`text-align`, `justify`)
  await goto_hydrated(page, `/structure`)
  const prose = page.locator(`main > p`)
  const code = page.locator(`code`)
  await expect(prose.filter({ hasNot: code }).first()).toHaveCSS(`text-align`, `justify`)
  // justified, a line before unbreakable code gets wide gaps
  await expect(prose.filter({ has: code }).first()).toHaveCSS(`text-align`, `start`)
  const off_center = await page.locator(`main > :is(h1, h2)`).evaluateAll((headings) =>
    headings.flatMap((heading) => {
      const range = document.createRange()
      range.selectNodeContents(heading)
      const [box, text] = [heading, range].map((node) => node.getBoundingClientRect())
      const offset = text.left + text.right - (box.left + box.right)
      return Math.abs(offset) > 2 ? [`${heading.textContent}: ${offset / 2}px`] : []
    }),
  )
  expect(off_center).toEqual([])
  const chip = page.locator(`.file-item`, { hasText: `mp-1.json` })
  expect((await chip.boundingBox())?.height).toBe(24)
  const symbol = page.locator(`.element-legend label:has(sub)`).first()
  // the chip hugs its text, the color picker's tap area reaches past it
  const [box, text, tap_area] = await symbol.evaluate((node) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const input = node.querySelector(`input`)
    if (!input) throw new Error(`no color picker`)
    range.setEndBefore(input)
    return [node, range, input].map((part) => part.getBoundingClientRect())
  })
  expect(text.left - box.left).toBeCloseTo(box.right - text.right, 0)
  expect(box.width - text.width).toBeLessThan(12)
  expect(box.height).toBeLessThan(23)
  expect(Math.min(tap_area.width, tap_area.height)).toBeGreaterThanOrEqual(24)
  const caret = await page.locator(`.mode-toggle svg`).first().boundingBox()
  if (!caret) throw new Error(`no color mode caret`)
  expect(box.x - caret.x - caret.width).toBeLessThan(10)
  // the × shows on tap or keyboard focus
  const items = page.locator(`.element-legend .legend-item`)
  const hide = items.locator(`button.toggle-visibility`)
  await expect(hide.first()).toHaveCSS(`opacity`, `0`)
  await items.first().locator(`label`).tap()
  await expect(hide.first()).toHaveCSS(`opacity`, `1`)
  await items.first().locator(`input`).focus()
  for (const _press of [`×`, `next color`, `next ×`]) await page.keyboard.press(`Tab`)
  await expect(hide.nth(1)).toBeFocused()
  await expect(hide.nth(1)).toHaveCSS(`opacity`, `1`)
  // the last × can be tapped up to the viewer's edge, not past it, wherever the legend sits
  for (const legend_right of [`0px`, `3px`, `3em`]) {
    const [past_edge, past_button] = await hide.last().evaluate((node, right) => {
      const viewer = node.closest<HTMLElement>(`.structure`)
      if (!viewer) throw new Error(`no viewer`)
      viewer.style.setProperty(`--struct-legend-right`, right)
      const button = node.getBoundingClientRect()
      const reach = -Number(getComputedStyle(node, `::before`).right.replace(`px`, ``))
      viewer.style.removeProperty(`--struct-legend-right`)
      return [button.right + reach - viewer.getBoundingClientRect().right, reach]
    }, legend_right)
    expect(past_edge, legend_right).toBeLessThanOrEqual(0.5)
    expect(past_button, legend_right).toBeLessThan(12)
  }
  // toolbar icons sit as close as on desktop
  const icons = await page
    .locator(`.structure .control-buttons`)
    .first()
    .locator(`button > svg`)
    .evaluateAll((svgs) =>
      svgs
        .map((svg) => svg.getBoundingClientRect())
        .filter(({ width }) => width > 0)
        .toSorted((one, two) => one.x - two.x),
    )
  expect(icons.length).toBeGreaterThan(2)
  const gaps = icons.slice(1).map((icon, idx) => icon.x - icons[idx].right)
  expect(Math.max(...gaps)).toBeLessThan(12)
})

test(`fonts scale with the screen width, not in steps`, async ({ page }) => {
  for (const [route, parts] of [
    [`/convex-hull`, [`.hull-title`]],
    [`/phase-diagram/pressure-temperature`, [`.plot-title-text`, `.axis-label`]],
  ] as const) {
    const sizes: number[][] = []
    for (const width of [320, 520, 640]) {
      await page.setViewportSize({ width, height: 800 })
      await goto_hydrated(page, route)
      sizes.push(
        await Promise.all(
          parts.map((part) =>
            page
              .locator(part)
              .first()
              .evaluate((node) => Number(getComputedStyle(node).fontSize.slice(0, -2))),
          ),
        ),
      )
    }
    for (const [part_idx, part] of parts.entries()) {
      const [first, ...rest] = sizes.map((row) => row[part_idx])
      let last = first
      for (const size of rest) {
        expect(size, part).toBeGreaterThan(last)
        last = size
      }
    }
  }
})

// [route, viewer, its title in the top left, its legend's last chip in the bottom right]
for (const [route, viewer, title, chip] of [
  [`/convex-hull`, `.convex-hull-3d`, `.hull-title`],
  [`/structure`, `.structure`, `.demo-overlay-label`, `.legend-item label`],
] as const) {
  test(`${route} tucks the corners of ${viewer} in on narrow screens`, async ({ page }) => {
    // px between the viewer's edges and what shows in its corners
    const gaps = async (width: number) => {
      await page.setViewportSize({ width, height: 800 })
      await goto_hydrated(page, route)
      const host = page.locator(viewer).first()
      const box_of = async (part: Locator) => {
        const [outer, inner] = await Promise.all([host.boundingBox(), part.boundingBox()])
        if (!outer || !inner) throw new Error(`${viewer} or its part is not shown`)
        const [left, top] = [inner.x - outer.x, inner.y - outer.y]
        const right = outer.width - left - inner.width
        return { left, top, right, middle: top + inner.height / 2 }
      }
      const icon = await box_of(host.locator(`.control-buttons .fullscreen-btn svg`))
      const label = await box_of(host.locator(title))
      // icons and title share a line, as far from the top as from the side
      expect(Math.abs(icon.top - icon.right)).toBeLessThan(1)
      expect(Math.abs(icon.middle - label.middle)).toBeLessThan(2)
      if (chip) {
        const { right } = await box_of(host.locator(chip).last())
        expect(Math.abs(right - icon.right)).toBeLessThan(2)
      }
      return [icon.right, label.left]
    }
    const [phone, tablet] = [await gaps(375), await gaps(700)]
    for (const [idx, gap] of phone.entries()) {
      expect(gap).toBeLessThan(8)
      expect(tablet[idx]).toBeGreaterThan(gap + 3)
    }
  })
}

test(`fields are as tall as the buttons beside them on a phone`, async ({ page }) => {
  for (const [route, form, height, toggle] of [
    [`/convex-hull`, `.composition-probe`, 20, `.convex-hull-info-toggle`],
    [`/structure/wulff`, `form:has(.miller-input)`, 24],
  ] as const) {
    await goto_hydrated(page, route)
    if (toggle) await page.locator(toggle).first().tap()
    const parts = page.locator(form).first().locator(`input, button`)
    await expect(parts.first()).toBeVisible()
    const heights = await parts.evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().height),
    )
    expect(new Set(heights), route).toEqual(new Set([height]))
  }
})

for (const route of [
  `/structure/multi-volume`,
  `/composition/formula`,
  `/convex-hull/synthesis-planning`,
]) {
  test(`${route} fits a 320px phone`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await goto_hydrated(page, route)
    await mount_lazy_demos(page)
    const scroll_width = () => page.evaluate(() => document.documentElement.scrollWidth)
    await expect.poll(scroll_width).toBe(320)
  })
}

for (const [route, viewer] of [
  [`/`, `.structure`],
  [`/structure`, `.structure`],
  [`/trajectory`, `.trajectory`], // its height is capped by an inline style
  [`/plot/bar-plot`, `.bar-plot`],
  [`/convex-hull`, `.convex-hull-canvas`],
] as const) {
  test(`${route} fits a phone held sideways`, async ({ page }) => {
    await page.setViewportSize({ width: 812, height: 375 })
    await goto_hydrated(page, route)
    await mount_lazy_demos(page)
    const box = page.locator(viewer).first()
    await expect.poll(async () => (await box.boundingBox())?.height).toBeLessThanOrEqual(375)
    expect((await box.boundingBox())?.height).toBeGreaterThan(250)
    await expect(page.locator(`#github-corner`)).toBeHidden()
  })
}

test(`a long file name keeps its ending on a phone`, async ({ page }) => {
  await goto_hydrated(page, `/structure/symmetry`)
  const name = page.locator(`.demo-overlay-label .middle-ellipsis`)
  await expect(name).toHaveText(/\.\w+$/)
  // whether it fits a phone hangs on the font: leave it less room than any needs
  await page.addStyleTag({ content: `.demo-overlay-label { max-width: 110px !important }` })
  const [shown, whole, start, end] = await name.evaluate((node) => {
    const [text, ends] = node.children
    const width_of = (pseudo: string) =>
      Number(getComputedStyle(ends, pseudo).width.replace(`px`, ``))
    return [
      node.clientWidth,
      text.getBoundingClientRect().width,
      width_of(`::before`),
      width_of(`::after`),
    ]
  })
  expect(whole).toBeGreaterThan(shown + 5) // the name is too long
  expect(end).toBeGreaterThan(40) // its ending is not squeezed
  expect(start).toBeGreaterThan(20)
  expect(start + end).toBeLessThanOrEqual(shown + 1)
})

test(`grouped legends wrap into the lines they were measured at`, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await goto_hydrated(page, `/plot/bar-plot`)
  await mount_lazy_demos(page)
  const frame = page.locator(`.plot-frame:has(.legend.wrap .group-chevron)`).first()
  await frame.scrollIntoViewIfNeeded()
  const read = () =>
    frame.evaluate((node) => {
      const legend = node.querySelector(`.legend`)
      const cells = [...(legend?.querySelectorAll(`.legend-group-header, .legend-item`) ?? [])]
      return {
        // px past the frame's bottom edge
        past_frame: Math.max(
          0,
          (legend?.getBoundingClientRect().bottom ?? Infinity) -
            node.getBoundingClientRect().bottom,
        ),
        n_lines: new Set(cells.map((cell) => Math.round(cell.getBoundingClientRect().top)))
          .size,
        chevron: getComputedStyle(node.querySelector(`.group-chevron`) ?? node).fontSize,
      }
    })
  await expect.poll(read).toEqual({ past_frame: 0, n_lines: 3, chevron: `9px` })
  // an entry longer than the frame ends in an ellipsis, not under a scrollbar
  const label = frame.locator(`.legend-label`).last()
  await label.evaluate((node) => (node.textContent = `a very long series name `.repeat(5)))
  await page.setViewportSize({ width: 330, height: 640 }) // measures the legend again
  const sideways = () =>
    label.evaluate((node) => {
      const [legend, plot] = [`.legend`, `.plot-frame`].map((selector) => {
        const element = node.closest(selector)
        if (!element) throw new Error(`no ${selector}`)
        return element
      })
      const [inner, outer] = [legend, plot].map((element) => element.getBoundingClientRect())
      return {
        cut_short: node.scrollWidth > node.clientWidth,
        overflow: getComputedStyle(node).textOverflow,
        scrolls: legend.scrollWidth > legend.clientWidth,
        margins: [inner.left - outer.left, outer.right - inner.right].map(Math.round),
      }
    })
  await expect
    .poll(sideways)
    .toEqual({ cut_short: true, overflow: `ellipsis`, scrolls: false, margins: [8, 8] })
  await expect.poll(async () => (await read()).past_frame).toBe(0)
})

// [route, viewer, two of its parts that ran into each other at phone width]
const PHONE_PARTS = [
  [
    `/convex-hull`,
    `.scatter:has(.hull-title)`,
    `.colorbar-wrapper .label`,
    `.control-buttons`,
  ],
  [`/convex-hull`, `.scatter:has-text("Crystallinity")`, `.hull-title`, `.control-buttons`],
  [
    `/spectral/electronic-structure`,
    `.electronic-structure`,
    `.sequence-control-bar`,
    `.panes`,
  ],
  [`/structure/xrd`, `.bar-plot:has(.bar-label)`, `.bar-label`, `.legend`],
  // a two-line title pushes the color bar down
  [
    `/convex-hull`,
    `.convex-hull-2d:has-text("O2 Pressure")`,
    `.temperature-slider`,
    `.colorbar-wrapper`,
  ],
  [`/phase-diagram`, `div.binary-phase-diagram`, `.isopleth .halo`, `.phase-diagram-legend`],
  // an axis title wraps once a legend or color bar below the plot shortens it
  [
    `/convex-hull/synthesis-planning`,
    `.scatter:has(.y-axis)`,
    `.y-axis .axis-label`,
    `.y-axis .tick text`,
  ],
  [`/trajectory`, `.scatter:has(.y2-axis)`, `.y2-axis .axis-label`, `.y2-axis .tick text`],
  [
    `/phase-diagram/pressure-temperature`,
    `.pt-phase-diagram`,
    `.region-labels text`,
    `.legend`,
  ],
  [
    `/phase-diagram/pressure-temperature`,
    `.pt-phase-diagram:has([data-type=critical])`,
    `.region-labels text`,
    `.special-label`,
  ],
] as const
for (const [route, viewer, first, second] of PHONE_PARTS) {
  test(`${route} keeps ${first} clear of ${second} on a phone`, async ({ page }) => {
    await goto_hydrated(page, route)
    await mount_lazy_demos(page)
    const host = page
      .locator(viewer)
      .filter({ has: page.locator(first) })
      .filter({ has: page.locator(second) })
      .first()
    await host.scrollIntoViewIfNeeded()
    const overlaps = () =>
      host.evaluate(
        (node, selectors) => {
          const [firsts, seconds] = selectors.map((selector) =>
            [...node.querySelectorAll(selector)].map((part) => part.getBoundingClientRect()),
          )
          if (!firsts.length || !seconds.length) return `not rendered`
          return firsts.flatMap((one) =>
            seconds.filter(
              (two) =>
                Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1 &&
                Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1,
            ),
          ).length
        },
        [first, second],
      )
    await expect.poll(overlaps).toBe(0)
  })
}
