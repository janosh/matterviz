import { THEME_OPTIONS, type ThemeMode } from '#lib/theme/index.ts'
import { expect, type Locator, type Page, test } from '@playwright/test'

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
    for (const selector of [
      `.sequence-control-bar`,
      `.cell-select`,
      `.toggle-visibility`,
      `.mode-toggle`,
    ])
      await expect_interactive(viewer.locator(selector).first())
    const fullscreen = viewer.locator(`.header-controls > .fullscreen-btn`)
    await expect(fullscreen).toHaveCSS(`min-width`, `32px`)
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
    await viewer.locator(`.header-controls > .fullscreen-btn`).tap()
    await check_pane(viewer.locator(`.fullscreen > .header-controls`), `.plot-controls-toggle`)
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
  const themes = THEME_OPTIONS.map((option) => option.value)
  const theme_icons = THEME_OPTIONS.map((option) => option.icon)

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.removeItem(`matterviz-theme`))
  })

  // ThemeControl lives in the root layout, so the light markdown page hydrates it fastest
  // under CI contention (the homepage carries periodic tables and 3D scenes)
  const light_route = `/acknowledgements`

  async function get_theme_control(page: Page) {
    await page.goto(light_route)
    const control = page.locator(`.theme-control`)
    await expect(control).toBeVisible({ timeout: 15_000 })
    return control
  }

  // The effect applying a theme only attaches after hydration, and app.html's inline FOUC
  // script sets data-theme before that, so retry the selection until data-theme flips to it
  async function select_theme(page: Page, control: Locator, mode: ThemeMode) {
    await expect(async () => {
      await control.selectOption(mode)
      await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, mode, {
        timeout: 1500,
      })
    }).toPass({ timeout: 15_000 })
  }

  test(`lists every theme option and applies each one's color scheme`, async ({ page }) => {
    const theme_control = await get_theme_control(page)
    const options = theme_control.locator(`option`)
    await expect(options).toHaveCount(5)
    for (let idx = 0; idx < themes.length; idx++) {
      await expect(options.nth(idx)).toHaveText(
        new RegExp(`${theme_icons[idx]}.*${themes[idx]}`, `i`),
      )
    }

    for (const theme of themes.filter((theme_name) => theme_name !== `auto`)) {
      await select_theme(page, theme_control, theme)
      const expected_scheme = theme === `white` || theme === `light` ? `light` : `dark`
      await expect
        .poll(
          () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
          { timeout: 15_000 },
        )
        .toBe(expected_scheme)
    }
  })

  test(`changes color theme from the command menu`, async ({ page }) => {
    const theme_control = await get_theme_control(page)
    await select_theme(page, theme_control, `white`)
    const menu_label = `Search the MatterViz site`
    const dialog = page.getByRole(`dialog`, { name: menu_label })
    await page.getByRole(`button`, { name: `Open search` }).click()
    await expect(dialog).toBeVisible()
    await dialog.getByRole(`combobox`, { name: menu_label }).fill(`dark colour appearance`)
    await dialog.getByRole(`option`, { name: /dark color theme/i }).click()
    // picking a command closes the menu; Ctrl+K during its fade-out would be lost
    await expect(dialog).toBeHidden()
    await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, `dark`)
    await expect(theme_control).toHaveValue(`dark`)
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem(`matterviz-theme`)))
      .toBe(`dark`)

    await page.keyboard.press(`Control+K`)
    await expect(dialog).toBeVisible()
    await dialog.getByRole(`combobox`, { name: menu_label }).fill(`white colour appearance`)
    await dialog.getByRole(`option`, { name: /white color theme/i }).click()
    await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, `white`)
    await expect(theme_control).toHaveValue(`white`)
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem(`matterviz-theme`)))
      .toBe(`white`)
  })

  test(`syntax highlighting colors follow app theme not OS preference`, async ({ page }) => {
    // Regression: starry-night gates its dark palette behind a prefers-color-scheme
    // media query; starry_night_theme_plugin (vite.config.ts) re-targets it to
    // data-theme so a manually chosen dark theme uses the dark palette even when
    // the OS prefers light. Variable name + colors below verified against
    // @wooorm/starry-night@3.9.0: storage-modifier-import is near-black (#1f2328) in
    // the light palette and must become the readable dark value (#f0f6fc).
    await page.emulateMedia({ colorScheme: `light` })
    const theme_control = await get_theme_control(page)
    await select_theme(page, theme_control, `dark`)

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            getComputedStyle(document.documentElement)
              .getPropertyValue(`--color-prettylights-syntax-storage-modifier-import`)
              .trim(),
          ),
        { timeout: 15_000 },
      )
      .toBe(`#f0f6fc`)
  })

  test(`auto theme responds to system preference`, async ({ page }) => {
    const theme_control = await get_theme_control(page)
    const html_element = page.locator(`html`)

    await theme_control.selectOption(`auto`)

    // Test dark preference
    await page.emulateMedia({ colorScheme: `dark` })
    await expect(html_element).toHaveAttribute(`data-theme`, `dark`, { timeout: 15_000 })

    // Test light preference
    await page.emulateMedia({ colorScheme: `light` })
    await expect(html_element).toHaveAttribute(`data-theme`, `light`, { timeout: 15_000 })
  })

  test(`persists preferences and handles page navigation`, async ({ browser }) => {
    // a fresh context without the beforeEach init script, which would wipe the stored theme
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(light_route)
    await page.evaluate(() => localStorage.removeItem(`matterviz-theme`))
    await page.reload()
    const theme_control = page.locator(`.theme-control`)
    await expect(theme_control).toBeVisible({ timeout: 15_000 })
    await select_theme(page, theme_control, `dark`)
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem(`matterviz-theme`)), {
        timeout: 15_000,
      })
      .toBe(`dark`)

    // survives a reload and a navigation (a light route: the heavy /bohr-atoms page timed
    // out under CI's software renderer)
    for (const reload of [true, false]) {
      if (reload) await page.reload()
      else await page.goto(`/acknowledgements`)
      await expect(theme_control).toHaveValue(`dark`, { timeout: 15_000 })
      await expect(page.locator(`html`)).toHaveAttribute(`data-theme`, `dark`, {
        timeout: 15_000,
      })
    }
    await context.close()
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
      await page.goto(route, { waitUntil: `networkidle` })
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

  // A caller's padding insets the drawing and, with it, the overlays that count from the well:
  // each keeps its distance from the content box instead of staying in the padding band. Listed
  // per well: one overlay and the edges it is anchored to (top right unless given). A
  // trajectory's buttons sit in its hover-revealed control bar.
  const slice_route = `/structure/isosurface?file=Si-CHGCAR.gz&view=slice`
  type Edge = `top` | `right` | `bottom` | `left`
  const top_right: Edge[] = [`top`, `right`]
  const padded_wells: [route: string, selector: string, overlay: string, edges?: Edge[]][] = [
    [`/structure`, `.structure`, `.control-buttons`],
    [`/spectral/brillouin-zone`, `.brillouin-zone`, `.control-buttons`],
    [`/spectral/fermi-surface`, `.fermi-surface`, `.control-buttons`],
    [`/structure/wulff`, `.wulff-shape`, `.control-buttons`],
    [`/convex-hull`, `.convex-hull-3d`, `.control-buttons`],
    [
      `/test/trajectory`,
      `.trajectory:has(> .sequence-control-bar.hover-visible)`,
      `.sequence-control-bar`,
    ],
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
      await page.goto(route, { waitUntil: `domcontentloaded` })
      const well = page.locator(selector).first()
      await expect(well.locator(`:scope > ${overlay}`)).toBeAttached({ timeout: 30_000 })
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
      const plain = await insets()
      await well.evaluate((node) => {
        node.style.cssText += `; padding: 30px; border: 5px solid; box-sizing: border-box`
      })
      // as far from the content box as from the unpadded well's edges (polled: a well that
      // draws at its measured size lays out again once it has shrunk)
      await expect
        .poll(async () => {
          const padded = await insets()
          return edges.map((edge) => Math.round(padded[edge] - plain[edge]))
        })
        .toEqual(edges.map(() => 0))
      for (const inset of Object.values(await insets()))
        expect(inset).toBeGreaterThanOrEqual(-0.5)
    })
  }

  // fullscreen looks like the page: the page color moves onto ::backdrop and the viewer keeps
  // its own translucent well over it, instead of trading the well for an opaque fill. The
  // backdrop rule ships with FullscreenButton, not app.css, so hosts without app.css get it too
  for (const color_scheme of [`light`, `dark`] as const) {
    test(`a fullscreen scene keeps its well over the page-colored backdrop (${color_scheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: color_scheme })
      await page.goto(`/spectral/brillouin-zone`, { waitUntil: `networkidle` })
      // the two cases must paint different pages, else a scheme-blind backdrop passes both
      await expect
        .poll(() =>
          page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
        )
        .toBe(color_scheme)
      const zone = page.locator(`.brillouin-zone`).first()
      const inline_bg = await zone.evaluate((node) => getComputedStyle(node).backgroundColor)
      await zone.hover()
      await zone.getByRole(`button`, { name: /^Enter fullscreen$/ }).click()
      await expect
        .poll(() => page.evaluate(() => Boolean(document.fullscreenElement)))
        .toBe(true)
      const { well, backdrop, page_bg } = await zone.evaluate((node) => ({
        well: getComputedStyle(node).backgroundColor,
        backdrop: getComputedStyle(node, `::backdrop`).backgroundColor,
        page_bg: getComputedStyle(document.body).backgroundColor,
      }))
      expect(well).toBe(inline_bg)
      expect(backdrop).toBe(page_bg)
    })
  }

  // the docked site table shares its viewer's well instead of an opaque panel beside it, and
  // its icon toggle shows the styled tooltip (one delegated from the page), not a native title
  test(`docked site table shares the structure's well and its toggle has a tooltip`, async ({
    page,
  }) => {
    // a structure with per-site forces, so it offers the site table
    await page.goto(`/structure/vectors`, { waitUntil: `networkidle` })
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
