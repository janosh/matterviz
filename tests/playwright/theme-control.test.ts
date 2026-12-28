import { THEME_OPTIONS, type ThemeMode } from '#lib/theme/index.ts'
import { expect, type Locator, type Page, test } from '@playwright/test'
import { EXPECT_TIMEOUT, goto_hydrated } from './helpers.ts'

const expect_page_backdrop = async (viewer: Locator) => {
  const page = viewer.page()
  const fullscreen = viewer.and(page.locator(`:fullscreen`))
  await expect(fullscreen).toHaveCount(1)
  const backdrop = await fullscreen.evaluate(
    (node) => getComputedStyle(node, `::backdrop`).backgroundColor,
  )
  await expect(page.locator(`body`)).toHaveCSS(`background-color`, backdrop)
}

// Exercise the components with the demo stylesheet removed, as on a host importing
// just the Svelte viewers. The dev server gives that stylesheet its own style tag.
test.describe(`embedded viewers @source`, () => {
  test.use({ hasTouch: true })
  const without_app_css = async (page: Page, route: string) => {
    await page.goto(route, { waitUntil: `networkidle` })
    await page
      .locator(`style[data-vite-dev-id$="/src/lib/app.css"]`)
      .evaluate((style) => style.remove())
    await expect(page.locator(`html`)).toHaveCSS(`--menu-bg`, ``)
  }
  const expect_interactive = async (control: Locator) => {
    await expect(control).toHaveCSS(`opacity`, `1`)
    await expect(control).toHaveCSS(`pointer-events`, `auto`)
  }

  test(`trajectory playback, plot and structure menus work without hovering`, async ({
    page,
  }) => {
    await without_app_css(page, `/test/trajectory`)
    const viewer = page.locator(`#vertical-layout`)
    const tick = viewer.locator(`svg .tick text`).first()
    await viewer.locator(`.plot-frame`).evaluate((el) => (el.style.color = `#def`))
    await expect(tick).toHaveCSS(`fill`, `rgb(221, 238, 255)`)
    for (const selector of [`.sequence-control-bar`, `.cell-select`, `.mode-toggle`])
      await expect_interactive(viewer.locator(selector).first())
    const legend_item = viewer.locator(`.element-legend .legend-item`).first()
    await legend_item.locator(`label`).tap()
    await expect_interactive(legend_item.locator(`.toggle-visibility`))
    const fullscreen = viewer.locator(`.header-controls > .fullscreen-btn`)
    await expect(fullscreen).toHaveCSS(`min-width`, `24px`)
    await expect(fullscreen).toHaveCSS(`min-height`, `32px`)
    const mode = viewer.getByRole(`button`, { name: `Change atom coloring mode` })
    await expect(mode).toHaveJSProperty(`tabIndex`, 0)
    await mode.tap()
    await expect(mode).toHaveAttribute(`aria-expanded`, `true`)
    const menu = viewer.locator(`.mode-dropdown`)
    for (const [scheme, bg, ink] of [
      [`light`, `rgb(255, 255, 255)`, `rgb(26, 26, 26)`],
      [`dark`, `rgb(47, 49, 55)`, `rgb(238, 238, 238)`],
    ]) {
      await viewer.evaluate((el, value) => (el.style.colorScheme = value), scheme)
      await expect(menu).toHaveCSS(`background-color`, bg)
      await expect(menu.locator(`.mode-option:not(.selected)`).first()).toHaveCSS(`color`, ink)
    }
  })

  test(`fixed notebook panes stay in the viewport, including in fullscreen`, async ({
    page,
  }) => {
    // Notebook hosts set this before the first viewer mounts.
    await page.route(`**/src/lib/host.ts*`, async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        body: `${await response.text()}\nhost.pane_position = 'fixed'\n`,
      })
    })
    await without_app_css(page, `/test/trajectory`)
    const viewer = page.locator(`#vertical-layout`)
    const check_pane = async (row: Locator, toggle: string) => {
      await row.locator(toggle).tap()
      const pane = row.locator(`.draggable-pane.pane-open`)
      await expect(pane).toHaveCSS(`position`, `fixed`)
      await expect(pane).toHaveJSProperty(`offsetParent`, null)
      await expect(pane).toBeInViewport({ ratio: 1 })
      await row.locator(toggle).tap()
    }
    await check_pane(viewer.locator(`.sequence-control-bar`), `.trajectory-export-toggle`)
    await page.locator(`body`).evaluate((body) => (body.style.backgroundColor = `#123456`))
    const plot = viewer.locator(`.plot-frame`)
    await plot.locator(`.header-controls > .fullscreen-btn`).tap()
    await expect_page_backdrop(plot)
    await check_pane(plot.locator(`.header-controls`), `.plot-controls-toggle`)
  })

  test(`tapping a phonon plot keeps playback controls available`, async ({ page }) => {
    await without_app_css(page, `/spectral/phonon-mode-explorer`)
    const explorer = page.locator(`#phonon-mode-explorer`)
    await explorer.locator(`.plot-pane`).tap()
    await expect_interactive(explorer.locator(`.trajectory-controls`))
  })

  for (const [route, label] of [
    [`/plot/ternary`, `.ternary .ticks text`],
    [`/plot/spacegroup-bar-plot`, `.crystal-system-overlays text`],
    [`/test/sunburst`, `.center-label`],
    [`/test/sankey`, `.node-label`],
  ]) {
    test(`${route} labels survive a dark host's SVG reset`, async ({ page }) => {
      await without_app_css(page, route)
      await page.addStyleTag({
        content: `body { color-scheme: dark; color: white; background: Canvas } svg { fill: none }`,
      })
      const text = page.locator(label).first()
      await expect(text).toHaveCSS(`fill`, `rgb(255, 255, 255)`)
      if (route === `/plot/ternary`) {
        await expect(page.locator(`.ternary .frame`).first()).toHaveCSS(
          `stroke`,
          `rgb(255, 255, 255)`,
        )
      }
      if (route === `/test/sankey`) {
        const bg = await page
          .locator(`body`)
          .evaluate((el) => getComputedStyle(el).backgroundColor)
        await expect(text).toHaveCSS(`stroke`, bg)
        await text.evaluate((el) => el.style.setProperty(`--sankey-label-halo`, `red`))
        await expect(text).toHaveCSS(`stroke`, `rgb(255, 0, 0)`)
      }
    })
  }

  test(`the convex hull orientation gizmo accepts touch`, async ({ page }) => {
    await without_app_css(page, `/test/convex-hull-performance?dim=3d&count=10`)
    await expect_interactive(page.locator(`.gizmo-wrapper`).first())
  })
})

test.describe(`ThemeControl`, () => {
  const timeout = { timeout: 15_000 }
  const saved_theme = (page: Page) =>
    page.evaluate(() => localStorage.getItem(`matterviz-theme`))

  // ThemeControl lives in the root layout, so the light markdown page hydrates it fastest
  // under CI contention (the homepage carries periodic tables and 3D scenes)
  const light_route = `/acknowledgements`

  async function get_theme_control(page: Page) {
    await page.goto(light_route)
    const control = page.locator(`.theme-control`)
    await expect(control).toBeVisible(timeout)
    return control
  }

  // The effect applying a theme only attaches after hydration, and app.html's inline FOUC
  // script sets data-theme before that, so retry the selection until data-theme flips to it
  async function select_theme(control: Locator, mode: ThemeMode) {
    const root = control.page().locator(`html`)
    await expect(async () => {
      await control.selectOption(mode)
      await expect(root).toHaveAttribute(`data-theme`, mode, { timeout: 1500 })
    }).toPass(timeout)
  }

  test(`lists every theme option and applies each one's color scheme`, async ({ page }) => {
    const control = await get_theme_control(page)
    const options = control.locator(`option`)
    await expect(options).toHaveCount(5)
    await expect(options).toHaveText(
      THEME_OPTIONS.map(({ icon, value }) => new RegExp(`${icon}.*${value}`, `i`)),
    )
    for (const { value } of THEME_OPTIONS) {
      if (value === `auto`) continue
      await select_theme(control, value)
      const scheme = value === `white` || value === `light` ? `light` : `dark`
      await expect(page.locator(`html`)).toHaveCSS(`color-scheme`, scheme, timeout)
    }
  })

  test(`changes color theme from the command menu`, async ({ page }) => {
    const theme_control = await get_theme_control(page)
    await select_theme(theme_control, `white`)
    const menu_label = `Search the MatterViz site`
    const dialog = page.getByRole(`dialog`, { name: menu_label })
    const search = dialog.getByRole(`combobox`, { name: menu_label })
    for (const theme of [`dark`, `white`]) {
      if (theme === `dark`) await page.getByRole(`button`, { name: `Open search` }).click()
      else await page.keyboard.press(`Control+K`)
      await expect(dialog).toBeVisible()
      await search.fill(`${theme} colour appearance`)
      await dialog
        .getByRole(`option`, { name: new RegExp(`${theme} color theme`, `i`) })
        .click()
      await expect(dialog).toBeHidden() // Ctrl+K during fade-out would be lost
      await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, theme)
      await expect(theme_control).toHaveValue(theme)
      await expect.poll(() => saved_theme(page)).toBe(theme)
    }
  })

  test(`syntax highlighting colors follow app theme not OS preference`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: `light` })
    await select_theme(await get_theme_control(page), `dark`)
    await goto_hydrated(page, `/guides/notebooks`) // has code blocks
    await expect(page.locator(`.pl-k`).first()).toHaveCSS(
      `color`,
      `rgb(255, 123, 114)`,
      timeout,
    )
  })

  test(`auto theme responds to system preference`, async ({ page }) => {
    const control = await get_theme_control(page)
    await control.selectOption(`auto`)
    for (const scheme of [`dark`, `light`] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, scheme, timeout)
    }
  })

  test(`persists preferences and handles page navigation`, async ({ page }) => {
    // Each test starts in a fresh Playwright context, including empty local storage.
    const control = await get_theme_control(page)
    await select_theme(control, `dark`)
    await expect.poll(() => saved_theme(page), timeout).toBe(`dark`)
    for (const reload of [true, false]) {
      if (reload) await page.reload()
      else await page.goto(`/papers`)
      await expect(control).toHaveValue(`dark`, timeout)
      await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, `dark`, timeout)
    }
  })
})

// Every orbitable 3D scene paints the one translucent --scene-bg well with the shared corner
// radius, and a composite paints that well once: the scenes nested in it stay flat
test.describe(`scene background`, () => {
  const scenes = [
    [`/structure`, `.structure`],
    [`/spectral/brillouin-zone`, `.brillouin-zone`],
    [`/spectral/fermi-surface`, `.fermi-surface`],
    [`/structure/wulff`, `.wulff-shape`],
    [`/convex-hull`, `.convex-hull-canvas:is(.convex-hull-3d, .convex-hull-4d)`],
    [`/convex-hull/chempot-diagram`, `.chempot-diagram-3d`],
    [`/phase-diagram/ternary`, `.ternary-phase-diagram`],
    [`/plot/scatter-plot-3d`, `.scatter-3d`],
    [`/trajectory`, `.trajectory`],
    [`/spectral/electronic-structure`, `.electronic-structure`],
    [`/neb`, `.neb-viewer .panes`],
    [`/spectral/phonon-mode-explorer`, `.phonon-mode-explorer .panes`],
  ] as const
  for (const [route, selector] of scenes) {
    test(`${route} ${selector} paints the scene well`, async ({ page }) => {
      test.slow()
      await goto_hydrated(page, route)
      const well = page.locator(selector).first()
      await well.scrollIntoViewIfNeeded()
      await expect(well).toBeVisible()
      const styles = await well.evaluate((node) => {
        // resolve the tokens where the well sits, so a page's own overrides count
        const probe = document.createElement(`div`)
        probe.style.cssText = `background: var(--scene-bg); border-radius: var(--scene-border-radius)`
        node.parentElement?.append(probe)
        const [expected, actual] = [probe, node].map((el) => getComputedStyle(el))
        const result = {
          background: [actual.backgroundColor, expected.backgroundColor],
          radius: [actual.borderTopLeftRadius, expected.borderTopLeftRadius],
          nested: [
            ...node.querySelectorAll(
              `.structure, .brillouin-zone, .fermi-surface, .scatter-3d`,
            ),
          ]
            // a BZ inset floats over its scene as a chip, not a nested well
            .filter((nested) => !nested.closest(`.bz-inset`))
            .map((nested) => getComputedStyle(nested).backgroundColor),
        }
        probe.remove()
        return result
      })
      expect(styles.background[0]).toBe(styles.background[1])
      expect(styles.background[0]).not.toBe(`rgba(0, 0, 0, 0)`)
      expect(styles.radius[0]).toBe(styles.radius[1])
      for (const nested of styles.nested) expect(nested).toBe(`rgba(0, 0, 0, 0)`)
    })
  }

  // Anchored edges should keep their inset from the content box when padding changes.
  const slice_route = `/structure/isosurface?file=Si-CHGCAR.gz&view=slice`
  type Edge = `top` | `right` | `bottom` | `left`
  const top_right: Edge[] = [`top`, `right`]
  const padded_wells: [route: string, selector: string, overlay: string, edges?: Edge[]][] = [
    [`/structure`, `.structure`, `.control-buttons`],
    [`/spectral/brillouin-zone`, `.brillouin-zone`, `.control-buttons`],
    [`/spectral/fermi-surface`, `.fermi-surface`, `.control-buttons`],
    [`/structure/wulff`, `.wulff-shape`, `.control-buttons`],
    [`/convex-hull`, `.convex-hull-3d`, `.control-buttons`],
    [`/test/trajectory`, `#vertical-layout`, `.sequence-control-bar.hover-visible`],
    [`/phase-diagram`, `div.binary-phase-diagram`, `.control-buttons`],
    [`/phase-diagram/ternary`, `.ternary-phase-diagram`, `.control-buttons`],
    [`/phase-diagram/ternary`, `.ternary-section`, `.pulse-overlay`],
    // its canvas is as tall as the room it measures: the content box, not the padding box
    [`/phase-diagram/ternary`, `.phase-stability-map`, `canvas`, [`top`, `bottom`]],
    [`/neb`, `.neb-viewer`, `.viewer-notices`, [`top`]],
    [slice_route, `.volume-slice`, `.header-controls`],
    [slice_route, `.volume-slice-view`, `.slice-position-control`, [`bottom`]],
    [`/structure/xrd#electron-diffraction-saed`, `.saed-pattern`, `.header-controls`],
    // title row, starting at the plot's computed left edge
    [`/phase-diagram`, `.gibbs-energy-plot`, `header`, [`top`, `left`]],
  ]
  for (const [route, selector, overlay, edges = top_right] of padded_wells) {
    test(`${route} ${selector} keeps ${overlay} inside a padded well`, async ({ page }) => {
      await goto_hydrated(page, route)
      const well = page.locator(selector).first()
      // The virtualized canvas has zero height until its first content-box measurement.
      await well
        .locator(`:scope > ${overlay}`)
        .waitFor({ state: overlay === `canvas` ? `visible` : `attached`, timeout: 30_000 })
      // px from each edge of the well's content box to the same edge of the overlay
      const insets = () =>
        well.evaluate((node, overlay_selector) => {
          const child = node.querySelector(`:scope > ${overlay_selector}`)
          if (!child) throw new Error(`no ${overlay_selector} in the well`)
          const style = getComputedStyle(node)
          const px = (prop: string) => Number(style.getPropertyValue(prop).slice(0, -2))
          const band = (side: string) => px(`border-${side}-width`) + px(`padding-${side}`)
          const outer = node.getBoundingClientRect()
          const inner = child.getBoundingClientRect()
          return {
            top: inner.top - outer.top - band(`top`),
            right: outer.right - inner.right - band(`right`),
            bottom: outer.bottom - inner.bottom - band(`bottom`),
            left: inner.left - outer.left - band(`left`),
          }
        }, overlay)
      // the corner inset shrinks with the content box, by up to 1.4px here: pin it
      await page.addStyleTag({ content: `* { --viewer-inset: 7px !important }` })
      const plain = await insets()
      await well.evaluate((node) => {
        node.style.cssText += `; padding: 30px; border: 5px solid; box-sizing: border-box`
      })
      // Wait for canvases that redraw at their new measured size.
      await expect(async () => {
        const padded = await insets()
        for (const edge of edges) expect(padded[edge], edge).toBeCloseTo(plain[edge], 0)
        expect(Math.min(...Object.values(padded))).toBeGreaterThanOrEqual(-0.5)
      }).toPass({ timeout: EXPECT_TIMEOUT })
    })
  }

  for (const color_scheme of [`light`, `dark`] as const) {
    test(`a fullscreen scene keeps its well over the page-colored backdrop (${color_scheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: color_scheme })
      await goto_hydrated(page, `/spectral/brillouin-zone`)
      await expect(page.locator(`html`)).toHaveCSS(`color-scheme`, color_scheme)
      const zone = page.locator(`.brillouin-zone`).first()
      const background = await zone.evaluate((node) => getComputedStyle(node).backgroundColor)
      await zone.hover()
      await zone.getByRole(`button`, { name: /^Enter fullscreen$/ }).click()
      await expect_page_backdrop(zone)
      await expect(zone).toHaveCSS(`background-color`, background)
    })
  }

  // the docked site table shares its viewer's well instead of an opaque panel beside it, and
  // its icon toggle shows the styled tooltip (one delegated from the page), not a native title
  test(`docked site table shares the structure's well and its toggle has a tooltip`, async ({
    page,
  }) => {
    // a structure with per-site forces, so it offers the site table
    await goto_hydrated(page, `/structure/vectors`)
    const viewer = page.locator(`.structure`).first()
    await viewer.hover()
    const toggle = viewer.getByRole(`button`, { name: `Show the site table` })
    await toggle.hover()
    await expect(
      page.getByRole(`tooltip`).filter({ hasText: `Show the site table` }),
    ).toBeVisible()
    await toggle.click()
    const row = page.locator(`.structure-site-layout.docked-sidebar-row`).first()
    const sticky_cell = row.locator(`.structure-site-sidebar th`).first()
    await expect(sticky_cell).toBeVisible()
    const styles = await row.evaluate((node) => {
      const bg = (el: Element | null) => (el ? getComputedStyle(el).backgroundColor : null)
      const probe = document.createElement(`div`)
      probe.style.background = `var(--scene-bg)`
      node.parentElement?.append(probe)
      const result = {
        row: bg(node),
        well: bg(probe),
        viewer: bg(node.querySelector(`:scope > .structure`)),
        sidebar: bg(node.querySelector(`.structure-site-sidebar`)),
        sticky: bg(node.querySelector(`.structure-site-sidebar th`)),
      }
      probe.remove()
      return result
    })
    expect(styles.row).toBe(styles.well)
    expect(styles.viewer).toBe(`rgba(0, 0, 0, 0)`)
    expect(styles.sidebar).toBe(`rgba(0, 0, 0, 0)`)
    // opaque, so rows scrolling under the header stay hidden
    expect(styles.sticky).toMatch(/^rgb\(/u)
  })
})
