import { expect, test, type Page } from '@playwright/test'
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

for (const route of demo_routes) {
  test(`${route} suits fingers and has readable text in both color schemes`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: `light`, reducedMotion: `reduce` })
    const response = await goto_hydrated(page, route)
    expect(response?.ok(), `an error page would pass`).toBe(true)
    // demos below the fold mount once they are near the screen
    for (const demo of await page.locator(`.lazy-mount`).all()) {
      await demo.scrollIntoViewIfNeeded()
      await expect(demo.locator(`> [data-lazy-placeholder]`)).toHaveCount(0, {
        timeout: 30_000,
      })
    }
    await page.waitForLoadState(`networkidle`)
    // A check while colors still fade over from the other scheme would see neither scheme
    await page.addStyleTag({ content: `*, ::before, ::after { transition: none !important }` })
    // polled: text fades in and scripts pick some colors
    const contrast = () => visual_rules(page, `contrast`)
    await expect.soft.poll(contrast, `light`).toEqual([])
    expect.soft(await visual_rules(page, `target-size`, `field-font`)).toEqual([])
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
