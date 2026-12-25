import { expect, type Locator, type Page, test } from '@playwright/test'
import type { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import {
  canvas_box,
  canvas_screenshot,
  dispatch_cancelable_keydown,
  drag_canvas,
  drop_file,
  EXPECT_TIMEOUT,
  goto_structure_test,
  IS_CI,
  enter_edit_atoms_mode,
  opacity_of,
  open_structure_control_pane,
  open_structure_export_pane,
  require_bbox,
  primary_modifier,
  primary_modifier_key,
  select_view_layout as select_structure_layout,
  set_scene_props,
  structure_canvas,
  settled_gizmo_handles,
  webgl_on_ci_for_tagged,
  expect_canvas_changed,
  expect_canvas_changed_by,
  expect_centered,
  expect_centered_card,
  expect_inline_spinner,
  zoom_wheel,
  canvas_center,
} from '../helpers.ts'

webgl_on_ci_for_tagged()

const section_body = (pane: Locator, title: string): Locator =>
  pane.getByRole(`region`, { name: title, exact: true })
type EventCall = { event: string; data?: unknown }
const clear_events = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const event_calls = Reflect.get(globalThis, `event_calls`)
    if (!Array.isArray(event_calls)) throw new TypeError(`event_calls is unavailable`)
    event_calls.length = 0
  })
const events_named = async (page: Page, event_name: string): Promise<EventCall[]> =>
  (
    await page.evaluate(
      () => (Reflect.get(globalThis, `event_calls`) as EventCall[] | undefined) ?? [],
    )
  ).filter(({ event }) => event === event_name)
const set_viewer_size = (viewer: Locator, width: number, height: number) =>
  viewer.evaluate(
    (el, size) => {
      el.style.setProperty(`--struct-width`, `${size.width}px`)
      el.style.setProperty(`--struct-height`, `${size.height}px`)
    },
    { width, height },
  )
// three reports uncaptured WebGPU errors through console.error. An out-of-bounds scissor
// drops the whole frame and nothing else on the page shows it.
const collect_webgpu_errors = (page: Page): string[] => {
  const errors: string[] = []
  page.on(`console`, (message) => {
    if (message.type() === `error` && message.text().includes(`WebGPU`)) {
      errors.push(message.text())
    }
  })
  return errors
}
const wait_for_event = async (
  page: Page,
  event_name: string,
  expected_props: string[],
  timeout?: number,
): Promise<EventCall> => {
  await expect
    .poll(async () => (await events_named(page, event_name)).length, { timeout })
    .toBeGreaterThan(0)
  const event = (await events_named(page, event_name)).at(-1)
  if (!event) throw new Error(`${event_name} was not emitted`)
  for (const prop of expected_props) {
    expect(event.data as Record<string, unknown>, event_name).toHaveProperty(prop)
  }
  return event
}
// The gizmo and legend chrome only draw while the viewer is active, so hover the canvas
// (clear of the chrome) and wait for the legend's mode toggle to fade in
const activate_viewer = async (page: Page, canvas: Locator): Promise<void> => {
  const box = await canvas_box(canvas)
  await page.mouse.move(box.x + 40, box.y + 40)
  await expect(page.locator(`#test-structure .atom-legend .mode-toggle`)).toHaveCSS(
    `opacity`,
    `1`,
  )
}
const fullscreen_button = (page: Page): Locator =>
  page
    .locator(`#test-structure > section.control-buttons`)
    .getByRole(`button`, { name: /^(?:Enter|Exit) fullscreen$/ })
// Outlast the viewer's 50 ms camera settle-sync timer on the page's own event loop: a longer
// timer set after it fires after it however busy the main thread is, unlike a Node-side sleep
const outlast_settle_sync = (page: Page): Promise<unknown> =>
  page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)))

// BaTiO3 perovskite POSCAR, 4 Å cubic unless the c axis is stretched
const batio3_poscar = (value_c = 4.0) =>
  `BaTiO3
1.0
4.0 0.0 0.0
0.0 4.0 0.0
0.0 0.0 ${value_c}
Ba Ti O
1 1 3
Direct
0.0 0.0 0.0
0.5 0.5 0.5
0.5 0.5 0.0
0.5 0.0 0.5
0.0 0.5 0.5`

const compressed_source_filename = `source-loop.json.gz`
const compressed_source_path = `/structures/${compressed_source_filename}`
// show_controls=always so buttons are visible and clickable without hover
const always_controls_url = `/test/structure?show_controls=always`
const source_structure = JSON.stringify({
  lattice: {
    matrix: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  },
  sites: [
    {
      species: [{ element: `H`, occu: 1 }],
      abc: [0, 0, 0],
      xyz: [0, 0, 0],
      label: `H1`,
      properties: {},
    },
  ],
})

test.describe(`compressed source URL`, () => {
  const routes = [
    [`/structure`, `h3`],
    [`/structure/symmetry`, `h2`],
  ]
  for (const [route_path, heading_tag] of routes) {
    test(`${route_path} keeps the compressed source URL after loading`, async ({ page }) => {
      const requests: string[] = []
      const wasm_gate = Promise.withResolvers<undefined>()
      if (route_path === `/structure/symmetry`) {
        await page.route(/moyo.*\.wasm(?:\?|$)/, async (route) => {
          await wasm_gate.promise
          await route.continue()
        })
      }
      await page.route(`**${compressed_source_path}`, (route) =>
        route.fulfill({ body: gzipSync(source_structure), contentType: `application/gzip` }),
      )
      page.on(`request`, (request) => {
        const path = new URL(request.url()).pathname
        if (path.startsWith(compressed_source_path.replace(/\.gz$/, ``))) requests.push(path)
      })

      await page.goto(`${route_path}?file=${compressed_source_filename}`, {
        waitUntil: `domcontentloaded`,
      })
      try {
        if (route_path === `/structure/symmetry`) {
          const loading = page.locator(`.loading-placeholder`)
          await expect(loading.getByRole(`status`)).toHaveText(`Analyzing symmetry...`)
          for (const width of [1200, 420]) {
            await page.setViewportSize({ width, height: 900 })
            // the slot and status can be read before the resize reflows, so retry until settled
            await expect(async () => {
              const slot = await require_bbox(loading)
              const { status, spinner, label } = await expect_inline_spinner(loading)
              expect_centered(status, slot)
              expect(spinner.height).toBeLessThanOrEqual(label.height)
              expect(slot.x + slot.width).toBeLessThanOrEqual(width)
            }).toPass()
          }
        }
      } finally {
        wasm_gate.resolve(undefined)
      }

      expect(new URL(page.url()).searchParams.get(`file`)).toBe(compressed_source_filename)
      await expect(page.locator(`.structure ${heading_tag}`).first()).toHaveText(
        `source-loop.json`,
      )
      expect(requests.length).toBeGreaterThan(0)
      expect(new Set(requests)).toEqual(new Set([compressed_source_path]))
    })
  }
})

test.describe(`Structure Component Tests`, () => {
  test.beforeEach(async ({ page }) => {
    await goto_structure_test(page)
  })

  test(`settings pane reflows inside a narrow two-column comparison`, async ({ page }) => {
    await goto_structure_test(page, `/test/structure?comparison=true&show_controls=always`)
    const comparison = page.locator(`.structure-test-layout.comparison`)
    await expect(comparison.locator(`.structure`)).toHaveCount(2)

    const structure = comparison.locator(`#test-structure`)
    await structure.getByRole(`button`, { name: `Structure controls` }).click()
    const pane = structure.locator(`.controls-pane`)
    await expect(pane).toBeVisible()

    await expect
      .poll(() =>
        pane.evaluate((pane_element) => {
          const viewer = pane_element.closest(`.structure`)
          const content = pane_element.querySelector(`.pane-content`)
          const control_tab = pane_element.querySelector(`.control-tab`)
          if (!viewer || !content || !control_tab) throw new Error(`Incomplete pane geometry`)
          const viewer_rect = viewer.getBoundingClientRect()
          const pane_rect = pane_element.getBoundingClientRect()
          const content_rect = content.getBoundingClientRect()
          const top = content_rect.top - pane_rect.top
          const bottom = pane_rect.bottom - content_rect.bottom
          const tab_rect = control_tab.getBoundingClientRect()
          return {
            narrow: viewer_rect.width < 420,
            // Both insets must be outside the scroller so they survive scrolling.
            symmetric_insets: top === bottom && top > pane_element.clientTop,
            contained:
              pane_rect.left >= viewer_rect.left - 1 &&
              Math.max(pane_rect.right, tab_rect.right) <= viewer_rect.right + 1,
            reflowed: content.scrollWidth <= content.clientWidth,
          }
        }),
      )
      .toEqual({ narrow: true, symmetric_insets: true, contained: true, reflowed: true })
  })

  // Fullscreen takes the row around the viewer, so a sidebar a host docks into it (a tool
  // panel) takes width from the scene and the viewer's own controls stay clear of it
  test(`fullscreen leaves room for a sidebar docked beside the viewer`, async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 })
    await structure_canvas(page).hover({ position: { x: 4, y: 4 }, force: true })
    await fullscreen_button(page).click()
    await page.waitForFunction(() =>
      document.fullscreenElement?.classList.contains(`structure-fullscreen-root`),
    )
    await page.evaluate(() => {
      const sidebar = document.createElement(`aside`)
      sidebar.style.flex = `0 0 400px`
      document.fullscreenElement?.append(sidebar)
    })
    await expect(page.locator(`#test-structure`)).toHaveCSS(`width`, `1200px`)
    await expect(page.locator(`#test-structure`)).toHaveCSS(`height`, `900px`)
    const canvas = await require_bbox(structure_canvas(page))
    expect([canvas.x, canvas.width, canvas.height]).toEqual([0, 1200, 900])
    await structure_canvas(page).hover({ position: { x: 4, y: 4 }, force: true })
    const button = await require_bbox(fullscreen_button(page))
    expect(button.x + button.width).toBeLessThanOrEqual(1200)
  })

  test(`measure mode controls visible by default and hide when disabled`, async ({ page }) => {
    const measure_dropdown = page.locator(`#test-structure .measure-mode-dropdown`)
    await expect(measure_dropdown).toBeVisible()

    await goto_structure_test(page, `/test/structure?enable_measure_mode=false`)
    await expect(measure_dropdown).toHaveCount(0)
  })

  // A resting toolbar menu sat at z-index 20 beside panes at 10 in the toolbar's stacking
  // context, so a controls pane dragged over the toolbar had those toggles painted on top;
  // and a viewer at its resting tier let later neighbours paint over its dragged-out panes.
  // An open menu needs no lift: it renders in the top layer.
  // The pane's border and shadow sat inside light-dark(), which takes colors only, so the
  // declarations were invalid and the pane had no edge against the page.
  test(`toolbar menus stay under a dragged pane, which shows its edges`, async ({ page }) => {
    const structure = page.locator(`#test-structure`)
    const measure = structure.locator(`.measure-mode-dropdown`)
    await expect(measure).toHaveCSS(`z-index`, `auto`)
    await structure.hover() // toolbar chrome only takes pointer events while hovered
    await measure.locator(`> button`).click()
    const menu = measure.locator(`.view-mode-dropdown`)
    await expect(menu).toHaveJSProperty(`popover`, `auto`)
    expect(await menu.evaluate((node) => node.matches(`:popover-open`))).toBe(true)
    await expect(measure).toHaveCSS(`z-index`, `auto`)
    await page.keyboard.press(`Escape`)
    await expect(menu).toHaveCount(0)

    const { pane_div: pane } = await open_structure_control_pane(page)
    await expect(pane).toHaveCSS(`border-top-width`, `1px`)
    await expect(pane).not.toHaveCSS(`box-shadow`, `none`)
    // a pane dragged out of its viewer must not sink under the next viewer's chrome
    await expect(structure).toHaveCSS(`z-index`, `12`)
  })

  test(`CellSelect reveals on hover, has an opaque themed surface, stays legible when narrow`, async ({
    page,
  }) => {
    const structure = page.locator(`#test-structure`)
    const cell_select = structure.locator(`.cell-select`)
    const toggle = cell_select.locator(`.toggle-btn`)

    await test.step(`appears on hover and hides on mouse leave`, async () => {
      await page.mouse.move(0, 0)
      await expect(cell_select).toHaveCSS(`opacity`, `0`)
      await structure.hover()
      await expect(cell_select).toHaveCSS(`opacity`, `1`)
      await page.mouse.move(0, 0)
      await expect(cell_select).toHaveCSS(`opacity`, `0`)
    })

    await test.step(`toggle has an opaque theme-aware surface`, async () => {
      // Resolve the hover token even while pointer events are disabled off-viewer.
      let previous: string | undefined
      for (const scheme of [`light`, `dark`]) {
        await page.evaluate(
          (value) => (document.documentElement.style.colorScheme = value),
          scheme,
        )
        const background = () => toggle.evaluate((el) => getComputedStyle(el).backgroundColor)
        await expect.poll(background).not.toBe(previous)
        const resting = await background()
        const hovered = await cell_select.evaluate((cell) => {
          const probe = document.createElement(`div`)
          probe.style.backgroundColor = `var(--cell-select-hover-surface)`
          cell.append(probe)
          const color = getComputedStyle(probe).backgroundColor
          probe.remove()
          return color
        })
        // computed colors carry alpha only when translucent: rgba(...) or a `/ alpha` part
        for (const color of [resting, hovered])
          expect(color, `${scheme} surface`).toMatch(
            /^(?:rgb|color|oklch|oklab|lab|lch)\([^/]+\)$/,
          )
        expect(hovered).not.toBe(resting)
        previous = resting
      }
    })

    // last: shrinks the viewer and opens the menu
    await test.step(`typography stays legible in narrow legends`, async () => {
      await structure.evaluate((element) =>
        element.style.setProperty(`--struct-min-width`, `0`),
      )
      await set_viewer_size(structure, 260, 400)
      await expect
        .poll(() => structure.evaluate((element) => element.clientWidth))
        .toBeLessThan(300)
      await structure.hover()
      await toggle.click() // the menu opens only on click
      await expect(cell_select.locator(`.dropdown`)).toBeVisible()

      const font_size = (locator: Locator) =>
        locator
          .first()
          .evaluate((el) => Number(getComputedStyle(el).fontSize.replace(`px`, ``)))
      const legend_label_size = await font_size(
        structure.locator(`.atom-legend .legend-item label`),
      )
      const toggle_size = await font_size(toggle)
      const preset_size = await font_size(cell_select.locator(`.preset-btn`))
      expect(toggle_size).toBeCloseTo(legend_label_size, 1)
      expect(preset_size).toBeGreaterThanOrEqual(legend_label_size)
    })
  })

  test(`reacts to background_color prop change from test page`, async ({ page }) => {
    const background_color_input = page.locator(
      `section:has-text("Controls for Test Page") label:has-text("Background Color") input[type="color"]`,
    )
    await background_color_input.fill(`#ff0000`)
    await expect(page.locator(`#test-structure`)).toHaveCSS(
      `background-color`,
      `rgba(255, 0, 0, 0.1)`,
    )
  })

  test(`claims plain-letter view toggles and leaves their chords to the browser`, async ({
    page,
  }) => {
    const structure_div = page.locator(`#test-structure`)
    // the shortcut listeners sit on the fullscreen root, the row around the viewer
    const fullscreen_root = page.locator(`.structure-fullscreen-root:has(#test-structure)`)
    // Enter the server-rendered viewer before its shortcut listeners mount during hydration.
    const scripts_ready = Promise.withResolvers<undefined>()
    await page.route(`**/*`, (route) =>
      route.request().resourceType() === `script`
        ? scripts_ready.promise.then(() => route.continue())
        : route.continue(),
    )
    try {
      await page.reload({ waitUntil: `commit` })
      await expect(fullscreen_root).not.toHaveAttribute(`data-fullscreen-hotkey`)
      await structure_div.hover()
    } finally {
      scripts_ready.resolve(undefined)
    }
    await expect(fullscreen_root).toHaveAttribute(`data-fullscreen-hotkey`)
    await structure_div.click()
    // a handled key is the one the viewer preventDefaults
    const handles = (init: Parameters<typeof dispatch_cancelable_keydown>[1]) =>
      dispatch_cancelable_keydown(structure_div, init).then((not_prevented) => !not_prevented)

    // view toggles are plain letters; the same key as a chord is left to browser and host
    for (const [key, button] of [
      [`f`, fullscreen_button(page)],
      [`i`, structure_div.locator(`.structure-info-toggle`)],
      [`g`, structure_div.locator(`.view-layout-dropdown > button`)],
    ] as const) {
      await expect(handles({ key }), `plain ${key}`).resolves.toBe(true)
      await expect(button).toHaveCSS(`box-shadow`, /0px 0px 0px 1px$/)
      await expect(handles({ key, [primary_modifier]: true }), `mod+${key}`).resolves.toBe(
        false,
      )
    }

    // The renderer remains mounted after the keyboard interactions. Do not assert on unrelated
    // page errors here: CI's SwiftShader adapter can report transient GPU allocation failures.
    // `g` left the viewer in the 2x2 grid, so there are four canvases by now.
    await expect(structure_div.locator(`canvas`).first()).toBeVisible()
  })

  // ⌘/Ctrl, the wheel's zoom chord, is often still held when a drag starts, so it orbits like a
  // plain drag; shift pans, moving the image while the camera stays put
  test(
    `dragging the canvas orbits the camera, shift-drag pans`,
    { tag: `@webgl` },
    async ({ page }) => {
      const canvas = structure_canvas(page)
      const camera_positions = async () =>
        (await events_named(page, `on_camera_move`)).map(
          ({ data }) => (data as { camera_position?: number[] }).camera_position ?? [],
        )
      // A pan re-derives the position from its target, which can land 1 ulp off (seen on CI:
      // y 12.570196065070439 vs 12.57019606507044); an orbit moves it by whole Å
      const same_position = (pos_a: number[] = [], pos_b: number[] = []) =>
        pos_a.length === pos_b.length &&
        pos_a.every((coord, idx) => Math.abs(coord - pos_b[idx]) <= 1e-9 * Math.abs(coord))
      let previous: number[] | undefined
      for (const [modifier, orbits] of [
        [`Shift`, false],
        [`Meta`, true],
        [`Control`, true],
        [undefined, true],
      ] as const) {
        await clear_events(page)
        if (modifier) await page.keyboard.down(modifier)
        await expect_canvas_changed_by(canvas, () => drag_canvas(canvas, { dx: 200 }))
        if (modifier) await page.keyboard.up(modifier)
        await expect.poll(async () => (await camera_positions()).length).toBeGreaterThan(0)
        const positions = await camera_positions()
        const label = `${modifier ?? `plain`} drag`
        if (orbits)
          expect(same_position(positions.at(-1), previous), `${label} orbits`).toBe(false)
        else {
          const moved = positions.filter((pos) => !same_position(pos, positions[0]))
          expect(moved, `${label} keeps the camera put`).toEqual([])
        }
        previous = positions.at(-1)
      }
    },
  )

  test(`an explicit origin camera pose is not auto-fitted`, async ({ page }) => {
    await set_scene_props(page, {
      camera_position: [0, 0, 0],
      camera_target: [0, 0, 10],
      rotate_speed: 0.03,
      rotation_damping: 0,
      auto_rotate: 0,
    })
    await clear_events(page)
    // A low-sensitivity drag makes a small orbit without subpixel pointer steps.
    await drag_canvas(structure_canvas(page), { dx: 20 })
    const event = await wait_for_event(page, `on_camera_move`, [`camera_position`])
    const { camera_position } = event.data as { camera_position: number[] }
    // The small orbit stays near the supplied origin; auto-fit would place it across the cell.
    expect(Math.hypot(...camera_position)).toBeLessThan(1)
  })

  test(`invalid FOVs do not break perspective auto-placement`, async ({ page }) => {
    const perspective_fit_errors: string[] = []
    page.on(`pageerror`, ({ message }) => {
      if (message.includes(`Invalid perspective fit`)) {
        perspective_fit_errors.push(message)
      }
    })
    await page.evaluate(async () => {
      for (const fov of [200, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
        window.dispatchEvent(
          new CustomEvent(`set-scene-props`, {
            detail: { camera_position: undefined, camera_projection: `perspective`, fov },
          }),
        )
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      }
      for (let frame_idx = 0; frame_idx < 2; frame_idx++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      }
    })
    expect(perspective_fit_errors).toEqual([])
  })

  test(`clicking a gizmo handle flies the camera`, { tag: `@webgl` }, async ({ page }) => {
    // the legend needs this much room, and its mode toggle is our viewer-active signal
    await page.setViewportSize({ width: 1400, height: 1200 })
    const canvas = structure_canvas(page)
    await activate_viewer(page, canvas)

    const handles = await settled_gizmo_handles(canvas)
    // A sweep can include edge pixels that only hover a handle, so try up to three candidates
    // and accept the first whose click reports a camera move.
    const candidates = [handles[0], handles[Math.floor(handles.length / 2)], handles.at(-1)]
    let camera_position: unknown
    for (const candidate of candidates) {
      if (!candidate) continue
      await page.mouse.move(candidate.x, candidate.y)
      await clear_events(page)
      await page.mouse.click(candidate.x, candidate.y)
      try {
        const event = await wait_for_event(page, `on_camera_move`, [`camera_position`], 1500)
        camera_position = (event.data as Record<string, unknown>).camera_position
        break
      } catch {
        // next candidate
      }
    }
    expect(camera_position).toEqual([
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    ])
  })

  // A second layout change inside Threlte's 250 ms resize window is applied by setSize()
  // mid-frame, before its `size` store updates. The gizmo laid out from that stale store
  // and scissored past the shrunken canvas, so WebGPU rejected every frame of the resize.
  test(`gizmo stays inside a canvas that shrinks mid-resize`, async ({ page }) => {
    const webgpu_errors = collect_webgpu_errors(page)
    await page.setViewportSize({ width: 1400, height: 1200 })
    const structure_div = page.locator(`#test-structure`)
    await activate_viewer(page, structure_canvas(page))
    await structure_div.evaluate(async (element) => {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      element.style.setProperty(`--struct-height`, `700px`)
      await wait(80) // let the ResizeObserver open the resize window
      element.style.setProperty(`--struct-height`, `300px`)
      await wait(300)
    })
    await expect(structure_canvas(page)).toHaveAttribute(`height`, `300`)
    expect(webgpu_errors).toEqual([])
  })

  test(`controls pane stays open while editing inputs, closes only on escape and outside clicks`, async ({
    page,
  }) => {
    const structure_div = page.locator(`#test-structure`)
    const controls_open_status = page.locator(`[data-testid="controls-open-status"]`)

    await test.step(`stays open when interacting with control inputs`, async () => {
      const { pane_div: pane } = await open_structure_control_pane(page)
      const radius = pane.locator(`label`).filter({ hasText: /Radius/ })
      const interact = async (input: Locator, act: (input: Locator) => Promise<unknown>) => {
        await expect(input).toBeVisible()
        await act(input)
        await expect(controls_open_status, input.toString()).toContainText(`true`)
        await expect(pane, input.toString()).toHaveClass(/pane-open/)
      }
      const click = (input: Locator) => input.click()
      await interact(pane.getByRole(`checkbox`, { name: `Atoms`, exact: true }), click)
      // Match the label span, since the text of the label also includes every option.
      await interact(pane.locator(`label:has(span:text-is("Bonds")) select`), (input) =>
        input.selectOption(`always`),
      )
      await interact(
        pane.locator(`label:has-text("Lattice Vectors") input[type=checkbox]`),
        click,
      )
      await interact(radius.locator(`input[type="number"]`), (input) => input.fill(`0.8`))
      await interact(radius.locator(`input[type="range"]`), (input) => input.fill(`0.6`))
      const color = section_body(pane, `Background`).locator(`input[type="color"]`)
      await interact(color, (input) => input.fill(`#00ff00`))
    })

    await test.step(`closes on escape and outside clicks`, async () => {
      const controls_toggle_button = structure_div.locator(`button.structure-controls-toggle`)
      const canvas = structure_div.locator(`canvas`)
      for (const [name, close] of [
        [`canvas click`, () => canvas.click({ position: { x: 100, y: 100 } })],
        [`toggle button`, () => controls_toggle_button.click()],
        [`escape key`, () => page.keyboard.press(`Escape`)],
        [`outside click`, () => page.locator(`body`).click({ position: { x: 10, y: 10 } })],
      ] as const) {
        const { pane_div } = await open_structure_control_pane(page)
        await close()
        await expect(controls_open_status, name).toContainText(`false`)
        await expect(pane_div, name).toBeHidden()
      }

      await expect(controls_toggle_button).toHaveAttribute(`aria-label`, `Structure controls`)
    })
  })

  test(
    `control inputs have intended effects on structure`,
    { tag: `@webgl` },
    async ({ page }) => {
      const { pane_div: control_pane } = await open_structure_control_pane(page)
      const canvas = structure_canvas(page)

      const atom_radius_input = control_pane
        .locator(`label`)
        .filter({ hasText: /Radius/ })
        .locator(`input[type="number"]`)
      await expect_canvas_changed_by(canvas, () => atom_radius_input.fill(`0.3`))

      const show_atoms_checkbox = section_body(control_pane, `Visibility`)
        .locator(`input[type="checkbox"]`)
        .first()
      await expect_canvas_changed_by(canvas, () => show_atoms_checkbox.uncheck())
      await show_atoms_checkbox.check()
    },
  )

  test(
    `selected_sites controls highlight spheres (no labels/lines)`,
    { tag: `@webgl` },
    async ({ page }) => {
      const canvas = structure_canvas(page)
      const labels = page.locator(`.selection-label`)
      await expect_canvas_changed_by(canvas, () =>
        page.locator(`[data-testid="btn-set-selected"]`).click(),
      )
      await expect(labels).toHaveCount(0)
      await expect_canvas_changed_by(canvas, () =>
        page.locator(`[data-testid="btn-clear-selected"]`).click(),
      )
      await expect(labels).toHaveCount(0)
    },
  )

  test(`measured_sites shows order labels and measurements; clear, reset, supercell and image atoms remove them`, async ({
    page,
  }) => {
    const set_measured = page.locator(`[data-testid="btn-set-measured"]`)
    const labels = page.locator(`.selection-label`)

    await test.step(`labels and measurements show, clear and reset remove them`, async () => {
      await set_measured.click()
      await expect(labels).toHaveText([`1`, `2`, `3`])

      const measurement = page.locator(`#test-structure .measure-label`).first()
      await expect(measurement).toBeVisible()
      await page.setViewportSize({ width: 1920, height: 1080 })
      await structure_canvas(page).hover({ position: { x: 4, y: 4 }, force: true })
      await fullscreen_button(page).click()
      await expect(page.locator(`#test-structure`)).toHaveCSS(`height`, `1080px`)
      await expect(measurement).toHaveCSS(`font-size`, `14px`)
      await fullscreen_button(page).click()

      await page.locator(`[data-testid="btn-clear-measured"]`).click()
      await expect(labels).toHaveCount(0)

      // the reset button clears measured_sites and the selected_sites they set, then leaves
      await set_measured.click()
      await expect(labels).toHaveCount(3)
      const reset_button = page.locator(
        `#test-structure button[aria-label="Reset selection and bond edits"]`,
      )
      await reset_button.click()
      await expect(labels).toHaveCount(0)
      await expect(reset_button).toBeHidden()
    })

    await test.step(`supercell scaling and image atoms toggle clear selections`, async () => {
      const supercell_input = page.locator(`[data-testid="supercell-input"]`)
      await set_measured.click()
      await expect(labels).toHaveCount(3)
      await supercell_input.fill(`2x2x2`)
      await expect(labels).toHaveCount(0)

      await supercell_input.fill(`1x1x1`)
      await set_measured.click()
      await expect(labels).toHaveCount(3)
      await page.locator(`[data-testid="image-atoms-checkbox"]`).click()
      await expect(labels).toHaveCount(0)
    })
  })

  test(
    `perspective and orthographic projections differ and both zoom`,
    { tag: `@webgl` },
    async ({ page }) => {
      test.setTimeout(IS_CI ? 90_000 : 45_000)
      const canvas = structure_canvas(page)
      const screenshots: Record<string, Buffer> = {}

      for (const projection of [`perspective`, `orthographic`]) {
        const { pane_div } = await open_structure_control_pane(page)
        const camera_projection_select = pane_div.locator(
          `label:has-text("Projection") select`,
        )
        await expect(camera_projection_select).toBeVisible()
        await camera_projection_select.scrollIntoViewIfNeeded()
        await camera_projection_select.selectOption(projection)
        await expect(camera_projection_select).toHaveValue(projection)

        // Close the pane before the baseline so its disappearance cannot count as zoom.
        await page.keyboard.press(`Escape`)
        await expect(pane_div).toBeHidden()
        await canvas.hover({ position: { x: 60, y: 60 } })
        screenshots[projection] = await canvas_screenshot(canvas)
        // Dispatch multiple wheel events to reduce CI flakiness from dropped inputs.
        await zoom_wheel(page, -250)
        await zoom_wheel(page, -250)
        await expect_canvas_changed(canvas, screenshots[projection])
      }

      expect(screenshots.perspective.equals(screenshots.orthographic)).toBe(false)
    },
  )
})

test(`CIF warnings clear the filename and toolbar after a block switch`, async ({ page }) => {
  await page.goto(`/structure`, { waitUntil: `domcontentloaded` })
  const viewer = page.locator(`.structure`).first()
  await viewer.locator(`canvas`).first().waitFor({ state: `attached` })
  const blocks = [`TiO2`, `quartz-alpha`].map((name) =>
    readFileSync(`src/site/structures/${name}.cif`, `utf8`),
  )
  // Omit the operations and contradict the formula to exercise the unverified preview.
  blocks[1] = blocks[1]
    .replace(/loop_\n_space_group_symop_operation_xyz[^]*?\n\n/, ``)
    .replace(`O  6`, `O  5`)
  await drop_file(page, viewer, blocks.join(`\n`), `demo-phases.cif`)
  await viewer.getByRole(`combobox`, { name: `CIF block` }).selectOption(`1`)
  const warning = viewer.locator(`.parse-warnings`)
  await expect(warning).toContainText(`P3121`)
  for (const width of [800, 330]) {
    await viewer.evaluate((node, size) => (node.style.width = `${size}px`), width)
    // Hover waits for the toolbar to settle as the view layout button disappears.
    const toolbar = viewer.locator(`:scope > .control-buttons`)
    await viewer.hover()
    await toolbar.hover()
    const [label, controls, notice] = await Promise.all(
      [viewer.locator(`.demo-overlay-label`), toolbar, warning].map((el) => require_bbox(el)),
    )
    expect(label.x + label.width).toBeLessThanOrEqual(controls.x)
    expect(notice.y).toBeGreaterThanOrEqual(
      Math.max(controls.y + controls.height, label.y + label.height),
    )
  }
  const preview = viewer.getByRole(`button`, { name: `Preview expansion` })
  await preview.click()
  const dialog = page.getByRole(`dialog`, { name: `Unverified expansion` })
  await expect(dialog).toContainText(`2 listed sites → 9 preview sites`)
  await expect(dialog.locator(`canvas`).first()).toBeVisible()
  const close = dialog.getByRole(`button`, { name: `Close` })
  await expect(dispatch_cancelable_keydown(close, { key: `i` })).resolves.toBe(true)
  await close.click()
  await expect(dialog).toBeHidden()
  await warning.getByRole(`button`, { name: `Dismiss message` }).click()
  await expect(preview).toBeHidden()
  await expect(warning).toHaveCount(0)
})

test.describe(`File Drop Functionality Tests`, { tag: `@webgl` }, () => {
  test.beforeEach(async ({ page }) => {
    await goto_structure_test(page)
  })

  // Regression: commit 10477bb9 added scene_props.camera_target for comparison-view
  // sync. It persisted across structure loads, causing the orbit center to shift to a
  // corner of the new cell instead of its center. The fix clears camera_target in
  // parse_file_content so rotation_target (unit cell center) takes precedence.
  test(`rotation center resets to new lattice center after file drop`, async ({ page }) => {
    const structure_div = page.locator(`#test-structure`)
    const canvas = structure_div.locator(`canvas`)

    // Rotate the initial structure (CsCl, ~6.26 Å cubic, center ≈ 3.13)
    // to populate scene_props.camera_target with the old structure's orbit center
    await expect_canvas_changed_by(canvas, () => drag_canvas(canvas, { dx: 120 }))
    await wait_for_event(page, `on_camera_move`, [`camera_target`])

    // Drop a BaTiO3 POSCAR (4 Å cubic, center = [2, 2, 2]) and wait for it to load and render
    await expect_canvas_changed_by(canvas, async () => {
      await drop_file(page, structure_div, batio3_poscar(), `BaTiO3.poscar`)
      await wait_for_event(page, `on_file_load`, []) // confirms parse_file_content ran
    })

    // Clear stale camera events from first rotation, then rotate the new structure.
    await clear_events(page)
    await expect_canvas_changed_by(canvas, () => drag_canvas(canvas, { dx: 160 }))

    // Orbit target should be near BaTiO3 center [2,2,2], not stale CsCl center [~3.13,~3.13,~3.13]
    const event = await wait_for_event(page, `on_camera_move`, [`camera_target`])
    const camera_target = (event.data as Record<string, unknown>).camera_target as number[]
    expect(camera_target).toEqual(camera_target.map(() => expect.closeTo(2, 0)))
  })
})

test.describe(`Export and edit controls`, () => {
  test.beforeEach(async ({ page }) => {
    await goto_structure_test(page, always_controls_url)
  })

  test(`JSON, XYZ, and PNG export buttons trigger downloads`, async ({ page }) => {
    const { pane_div: export_pane } = await open_structure_export_pane(page)

    const export_cases = [
      { title_selector: `Download JSON`, extension: `.json` },
      { title_selector: `Download XYZ`, extension: `.xyz` },
      { title_selector: `PNG`, extension: `.png` },
    ]
    for (const { title_selector, extension } of export_cases) {
      // by name: the hover tooltip strips a title while the pointer rests on its button
      const export_btn = export_pane.getByRole(`button`, { name: title_selector })
      await expect(export_btn).toBeVisible()
      // Cap each wait: a hung GPU toBlob used to burn the whole 90s test budget on PNG.
      const [download] = await Promise.all([
        page.waitForEvent(`download`, { timeout: 20_000 }),
        export_btn.click(),
      ])
      expect(await download.path()).toBeTruthy()
      expect(download.suggestedFilename()).toMatch(new RegExp(`\\${extension}$`, `u`))
      await expect(export_btn).toBeEnabled()
    }
  })

  test(`keeps the bond-edit toolbar inside a narrow viewer on a second row`, async ({
    page,
  }) => {
    const structure_div = page.locator(`#test-structure`)
    await set_viewer_size(structure_div, 300, 500)
    await page.locator(`[data-testid="btn-set-edit-bonds"]`).click()

    const [structure_box, controls_box, toolbar_box] = await Promise.all([
      require_bbox(structure_div, `structure`),
      require_bbox(structure_div.locator(`section.control-buttons`), `control buttons`),
      require_bbox(structure_div.locator(`.edit-mode-toolbar`), `edit toolbar`),
    ])
    expect(toolbar_box.x).toBeGreaterThanOrEqual(structure_box.x - 1)
    expect(toolbar_box.x + toolbar_box.width).toBeLessThanOrEqual(
      structure_box.x + structure_box.width + 1,
    )
    expect(toolbar_box.y).toBeGreaterThanOrEqual(controls_box.y + controls_box.height)
    expect(toolbar_box.y + toolbar_box.height).toBeLessThanOrEqual(
      structure_box.y + structure_box.height + 1,
    )
  })
})

test.describe(`Show Buttons Tests`, () => {
  for (const mode of [`never`, `hover`, `always`]) {
    test(`show_controls=${mode} reveals buttons ${mode}`, async ({ page }) => {
      await goto_structure_test(page, `/test/structure?show_controls=${mode}`)
      const viewer = page.locator(`#test-structure`)
      const row = viewer.locator(`section.control-buttons`)
      const toggle = page.locator(`.structure-info-toggle`)
      await page.mouse.move(0, 0)
      if (mode === `never`) {
        await expect(row).toHaveClass(/^(?!.*(?:always|hover)-visible)/)
        await viewer.hover()
        await expect(toggle).toBeHidden()
        return
      }
      await expect(row).toHaveClass(new RegExp(`${mode}-visible`))
      await expect(row).toHaveCSS(`opacity`, mode === `hover` ? `0` : `1`)
      await viewer.hover()
      await expect(row).toHaveCSS(`opacity`, `1`)
      await expect(toggle).toBeVisible()
      if (mode === `hover`) {
        await toggle.click()
        await toggle.blur()
        await page.mouse.move(0, 0)
        await expect(row.locator(`.structure-info-pane`)).toHaveClass(/pane-open/)
        await expect(row).toHaveCSS(`pointer-events`, `auto`)
        await expect(row).toHaveCSS(`opacity`, `1`)
      }
    })
  }
})

test(`shortcut help opens at the left-aligned keys in a long info pane`, async ({ page }) => {
  await goto_structure_test(page, always_controls_url)
  const viewer = page.locator(`#test-structure`)
  const list = viewer.locator(`.structure-info-pane .shortcuts-list`)
  await viewer.press(`${primary_modifier_key}+/`)
  await expect(list.locator(`summary`)).toBeFocused()
  await expect(list.getByText(`Show keyboard shortcuts`)).toBeInViewport()
  const keys = list.locator(`dt > kbd:first-child`)
  const left_edges = await keys.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().left),
  )
  expect(left_edges.length).toBeGreaterThan(5)
  expect(Math.max(...left_edges) - Math.min(...left_edges)).toBeLessThan(1)
  await page.keyboard.press(`Escape`)
  await expect(list).toBeHidden()
})

test(`info pane's Wyckoff table fills the pane's width`, async ({ page }) => {
  await goto_structure_test(page, always_controls_url)
  // wider than the table's columns need, so a table sized to its content would fall short
  await page.addStyleTag({
    content: `.structure-info-pane { width: 600px !important; max-width: none !important; }`,
  })
  await page.locator(`.structure-info-toggle`).click()
  const details = page.locator(`.structure-info-pane details.wyckoff`)
  // a row, not the <table>: a display:block table box spans the pane while its rows hug content
  const table = details.locator(`thead tr`)
  await expect(table).toBeVisible({ timeout: 15_000 })
  const [details_box, table_box] = await Promise.all(
    [details, table].map((el) => el.boundingBox()),
  )
  expect(table_box?.width).toBeCloseTo(details_box?.width ?? 0, 0)
})

test(`should trigger on_file_load event when structure is loaded from a source URL`, async ({
  page,
}) => {
  const ownership_warnings: string[] = []
  page.on(`console`, (message) => {
    if (message.text().includes(`ownership_invalid`)) ownership_warnings.push(message.text())
  })
  await goto_structure_test(page, `/test/structure?source=/structures/mp-1.json`)
  await wait_for_event(page, `on_file_load`, [`structure`, `filename`])
  expect(ownership_warnings).toEqual([])
})

test.describe(`Structure Event Handler Tests`, () => {
  test.beforeEach(async ({ page }) => {
    await goto_structure_test(page, always_controls_url)
  })

  const wait_for_camera_move = async (
    page: Page,
  ): Promise<{ camera_target: number[]; camera_zoom: number }> => {
    const event = await wait_for_event(page, `on_camera_move`, [
      `camera_target`,
      `camera_zoom`,
    ])
    const { camera_target, camera_zoom } = event.data as {
      camera_target: number[]
      camera_zoom: number
    }
    expect(camera_target.every(Number.isFinite), `camera_target`).toBe(true)
    expect(Number.isFinite(camera_zoom), `camera_zoom`).toBe(true)
    return { camera_target, camera_zoom }
  }

  // Two segments, each held until the per-frame active-move sync reports it, so even a software
  // renderer draws a frame mid-drag and the sync reports a pose before the final one
  const drag_camera = async (page: Page) => {
    const box = await canvas_box(structure_canvas(page))
    const [center_x, center_y] = [box.x + box.width / 2, box.y + box.height / 2]
    const count_moves = async () => (await events_named(page, `on_camera_move`)).length
    await page.mouse.move(center_x - 80, center_y)
    await page.mouse.down()
    for (const end_x of [center_x, center_x + 80]) {
      const moves_before = await count_moves()
      await page.mouse.move(end_x, center_y, { steps: 3 })
      await expect.poll(count_moves).toBeGreaterThan(moves_before)
    }
    await page.mouse.up()
    return box
  }
  const reset_camera_button = (page: Page) =>
    page.locator(`#test-structure .controls-pane button.reset-camera`)

  test(`import notices and file errors overlay the viewer without shrinking its canvas`, async ({
    page,
  }) => {
    const viewer = page.locator(`#test-structure`)
    const canvas = structure_canvas(page)
    const chgcar = `H\n1\n1 0 0\n0 1 0\n0 0 1\nH\n1\nDirect\n0 0 0\n\n2 2 2\n1 2 3 4 5 6 7 8`
    for (const filename of [`A.CHGCAR`, `B.CHGCAR`]) {
      await clear_events(page)
      await drop_file(page, viewer, chgcar, filename)
      await wait_for_event(page, `on_file_load`, [`filename`])
    }
    const notice = viewer.locator(`.viewer-toast`).getByRole(`status`)
    await expect(notice).toContainText(`Added 1 volume from B.CHGCAR`)
    expect(await require_bbox(canvas)).toEqual(await require_bbox(viewer))
    const notice_box = await require_bbox(notice)
    const viewer_box = await require_bbox(viewer)
    expect(notice_box.y + notice_box.height).toBeLessThanOrEqual(
      viewer_box.y + viewer_box.height,
    )
    // self-hides after the toast duration (2 s) instead of waiting for a dismiss click
    await expect(notice).toHaveText(``, { timeout: 5000 })
    await drop_file(page, viewer, `invalid structure`, `${`long-filename-`.repeat(20)}.cif`)
    await wait_for_event(page, `on_error`, [`error_msg`])
    // the card inside StatusMessage's alert live region, which also wraps it when empty
    const alert = viewer
      .locator(`[role="alert"] > .status-message`)
      .filter({ hasText: `Failed to load` })
    await expect(alert).toBeVisible()
    const viewer_bounds = await expect_centered_card(alert, viewer)
    expect(await require_bbox(canvas)).toEqual(viewer_bounds)
    expect(await alert.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    )
    await alert.getByRole(`button`, { name: `Dismiss message` }).click()
    await expect(alert).toHaveCount(0)
    expect(await require_bbox(canvas)).toEqual(await require_bbox(viewer))
  })

  test(
    `camera drag emits distinct on_camera_move events; r resets it, Shift+R does not`,
    { tag: `@webgl` },
    async ({ page }) => {
      await clear_events(page)
      const box = await drag_camera(page)
      type Pose = { camera_position: number[]; camera_target: number[] }
      const distance = ({ camera_position, camera_target }: Pose) =>
        Math.hypot(...camera_position.map((coord, axis) => coord - camera_target[axis]))
      let fitted_distance = Number.NaN // orbiting keeps the fitted distance

      await test.step(`camera movement emits distinct on_camera_move events`, async () => {
        await wait_for_camera_move(page)
        // the final pose syncs once the controls settle, after the first event already landed
        await expect
          .poll(async () => (await events_named(page, `on_camera_move`)).length)
          .toBeGreaterThan(1)
        const camera_moves = await events_named(page, `on_camera_move`)
        for (let move_idx = 1; move_idx < camera_moves.length; move_idx++) {
          expect(camera_moves[move_idx].data).not.toEqual(camera_moves[move_idx - 1].data)
        }
        fitted_distance = distance(camera_moves.at(-1)?.data as Pose)
      })

      await test.step(`pressing r resets the camera; Shift+R does not`, async () => {
        await clear_events(page)
        // mouse.move, not hover(): the shortcut only needs the pointer over the viewer, and
        // hover()'s actionability check trips on the overlays the drag leaves behind
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.keyboard.press(`Shift+R`)
        expect(await events_named(page, `on_camera_reset`)).toHaveLength(0)
        await page.keyboard.press(`r`)
        await expect(page.locator(`#test-structure .view-layout-dropdown > button`)).toHaveCSS(
          `box-shadow`,
          /0px 0px 0px 1px$/,
        )
        await wait_for_event(page, `on_camera_reset`, [`structure`, `camera_target`])
      })

      // Reset re-frames the structure at the fitted distance. OrbitControls.reset() restored a
      // pose saved before the first fit: a camera inside the cell that a single atom filled.
      await test.step(`double-click resets to the fitted camera distance`, async () => {
        await clear_events(page)
        await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
        const reset = await wait_for_event(page, `on_camera_reset`, [`camera_position`])
        expect(distance(reset.data as Pose)).toBeCloseTo(fitted_distance, 3)
      })
    },
  )

  // Nothing dollies a perspective camera's zoom, so it has none to report. The multi-view
  // grid makes this reachable: its primary pane — the one wired to on_camera_move — is the
  // perspective view, and a payload carrying `camera_zoom: undefined` would claim otherwise.
  test(`perspective camera moves omit zoom`, { tag: `@webgl` }, async ({ page }) => {
    await set_scene_props(page, { camera_projection: `perspective` })
    await clear_events(page)
    await drag_camera(page)
    const move = await wait_for_event(page, `on_camera_move`, [`camera_target`])
    expect(move.data).not.toHaveProperty(`camera_zoom`)
  })

  test(
    `should trigger on_camera_reset event when camera is reset`,
    { tag: `@webgl` },
    async ({ page }) => {
      // Move the camera so camera_has_moved flips true and the reset button appears
      await clear_events(page)
      const initial_box = await drag_camera(page)
      const { camera_target: target_before_reset } = await wait_for_camera_move(page)
      await clear_events(page)
      await open_structure_control_pane(page)
      const reset_btn = reset_camera_button(page)
      await expect(reset_btn).toBeVisible()
      await reset_btn.click()
      const reset_event = await wait_for_event(page, `on_camera_reset`, [
        `structure`,
        `camera_target`,
        `camera_zoom`,
      ])
      const { camera_target: reset_target, camera_zoom: reset_zoom } = reset_event.data as {
        camera_target: number[]
        camera_zoom: number
      }
      expect(reset_target).toEqual(
        target_before_reset.map((coord) => expect.closeTo(coord, 12)),
      )

      await set_viewer_size(
        page.locator(`#test-structure`),
        Math.round(initial_box.width * 0.65),
        initial_box.height,
      )
      const resized_box = await canvas_box(structure_canvas(page))
      await clear_events(page)
      // Wheel over the canvas's left edge, not its center: the open pane is anchored to the
      // viewer's right side and covers the middle, where the scroll would go to the pane.
      await page.mouse.move(
        resized_box.x + resized_box.width * 0.15,
        resized_box.y + resized_box.height / 2,
      )
      await zoom_wheel(page, -120)
      await wait_for_camera_move(page)
      await clear_events(page)
      await reset_btn.click()
      const resized_reset = await wait_for_event(page, `on_camera_reset`, [`camera_zoom`])
      const { camera_zoom: resized_zoom } = resized_reset.data as { camera_zoom: number }
      // the reset re-fits to the narrower viewer, dropping the wheel zoom-in: the structure's
      // width and height each fit their own edge, so only the width shrinking can tighten the
      // zoom, by at most the width ratio
      const width_ratio = resized_box.width / initial_box.width
      expect(resized_zoom / reset_zoom).toBeGreaterThanOrEqual(width_ratio - 0.01)
      expect(resized_zoom / reset_zoom).toBeLessThanOrEqual(1.01)
    },
  )

  // Wheel zoom must leave the orbit target alone: with zoomToCursor the target follows the
  // pointer and zooming back out never returns it, so a few flicks walk the structure into a
  // corner. Zooming also has to register as a camera move — OrbitControls fires start and end
  // in the same tick for a wheel, and the reset control only appears once a move is reported.
  test(`a click reports no camera move; wheel zoom reports one during auto-rotate and leaves the orbit target put`, async ({
    page,
  }) => {
    const canvas = structure_canvas(page)
    const box = await canvas_box(canvas)

    await test.step(`click without camera movement does not report a move`, async () => {
      await clear_events(page)
      await canvas.click({ position: { x: box.width / 2, y: box.height / 2 }, force: true })
      await outlast_settle_sync(page) // asserts an absence, which has no DOM signal
      expect(await events_named(page, `on_camera_move`)).toHaveLength(0)

      const { pane_div } = await open_structure_control_pane(page)
      await expect(reset_camera_button(page)).toHaveCount(0)
      await page.keyboard.press(`Escape`) // the wheel step starts with the pane closed
      await expect(pane_div).toBeHidden()
    })

    await test.step(`wheel zoom reports during auto-rotate and leaves the orbit target put`, async () => {
      const wheel = (x_ratio: number, y_ratio: number, delta_y: number) =>
        canvas.dispatchEvent(`wheel`, {
          bubbles: true,
          cancelable: true,
          clientX: box.x + box.width * x_ratio,
          clientY: box.y + box.height * y_ratio,
          deltaY: delta_y,
          metaKey: true, // passes the viewer's WheelZoomGate without activating it
        })
      await set_scene_props(page, { auto_rotate: 1 })

      await clear_events(page)
      await wheel(0.5, 0.5, -120)
      const { camera_target: target_before, camera_zoom: zoom_before } =
        await wait_for_camera_move(page)

      // zoom in and back out far off-center, where cursor zoom would drag the target along
      await clear_events(page)
      for (const delta of [-120, -120, -120, 120, 120]) await wheel(0.8, 0.8, delta)

      const { camera_target: target_after, camera_zoom: zoom_after } =
        await wait_for_camera_move(page)
      expect(zoom_after).toBeGreaterThan(zoom_before)
      for (const [axis_idx, coord] of target_after.entries()) {
        expect(coord, `axis ${axis_idx}`).toBeCloseTo(target_before[axis_idx], 6)
      }

      await open_structure_control_pane(page)
      await expect(reset_camera_button(page)).toBeVisible()
    })
  })

  // WheelZoomGate through SceneCamera's OrbitControls: a plain wheel over an idle embedded
  // viewer scrolls the page and moves no camera, one after a click zooms instead
  test(`plain wheel over an idle viewer scrolls the page; after a click it zooms`, async ({
    page,
  }) => {
    const canvas = structure_canvas(page)
    await page.evaluate(() => (document.body.style.minHeight = `300vh`))
    const read_scroll = () => page.evaluate(() => window.scrollY)
    // re-aim at the canvas each time, since page scrolls move it under the pointer
    const aim = async () => {
      const { x: coord_x, y: coord_y } = await canvas_center(canvas)
      await page.mouse.move(coord_x, coord_y)
    }
    await aim()
    await clear_events(page)
    const scroll_idle = await read_scroll()
    await page.mouse.wheel(0, 150)
    await expect(page.locator(`#test-structure .wheel-zoom-hint`)).toContainText(
      /(?:⌘|Ctrl) \+ scroll to zoom · click to interact/,
    )
    await expect.poll(read_scroll).toBeGreaterThan(scroll_idle)
    // asserts an absence: a zoom reports its move on wheel end or via the settle-sync timer
    await outlast_settle_sync(page)
    expect(await events_named(page, `on_camera_move`)).toHaveLength(0)

    await canvas.click({ position: { x: 5, y: 5 }, force: true })
    await aim()
    const scroll_active = await read_scroll()
    await clear_events(page)
    await page.mouse.wheel(0, -150)
    await wait_for_camera_move(page)
    expect(await read_scroll()).toBe(scroll_active)
  })
})

test.describe(`Element Visibility Toggle`, () => {
  const legend_item = (page: Page, idx = 0): Locator =>
    page.locator(`#test-structure .atom-legend .legend-item`).nth(idx)

  test.beforeEach(async ({ page }) => {
    await goto_structure_test(page)
  })

  test(`hover chrome reveals repeatedly; element badge tooltip uses light theme colors`, async ({
    page,
  }) => {
    await test.step(`hover chrome reveals repeatedly`, async () => {
      // Regression: `viewer_active` was a `$derived(hovered || focused)` reading the $bindable
      // `hovered` prop, which went stale after the first hover/leave cycle so the mode toggle
      // only appeared on the very first mouseenter until page reload.
      await page.setViewportSize({ width: 1400, height: 1200 })
      const toggle = page.locator(`#test-structure .atom-legend .mode-toggle`)
      const canvas = structure_canvas(page)

      for (let cycle = 0; cycle < 3; cycle++) {
        await activate_viewer(page, canvas)
        await page.mouse.move(3, 3) // move off the viewer
        await expect(toggle).toHaveCSS(`opacity`, `0`)
      }
      await legend_item(page).locator(`input[type=color]`).focus()
      await page.keyboard.press(`Tab`)
      const hide = legend_item(page).locator(`button.toggle-visibility`)
      await expect(hide).toBeFocused()
      await expect(hide).toHaveCSS(`opacity`, `1`)
    })

    await test.step(`element badge tooltip sits above its badge in light theme colors`, async () => {
      await page.emulateMedia({ colorScheme: `light` })
      await page.locator(`#test-structure`).hover()
      const label = legend_item(page).locator(`label`)
      await label.hover({ force: true })
      const tooltip = page.locator(`.custom-tooltip`)
      await expect(tooltip).toBeVisible()
      // beside the badge it would cover the neighboring legend items
      await expect(tooltip).toHaveAttribute(`data-placement`, `top`)

      await expect(tooltip).not.toHaveCSS(`background-color`, /rgba?\(0,\s*0,\s*0/)
      await expect(tooltip).not.toHaveCSS(`color`, /rgb\(255,\s*255,\s*255\)/)
    })
  })

  test(
    `toggling an element hides its atoms, and the hidden state persists`,
    { tag: `@webgl` },
    async ({ page }) => {
      const canvas = structure_canvas(page)
      const first_item = legend_item(page)
      const toggle_button = first_item.locator(`button.toggle-visibility`)
      const label = first_item.locator(`label`)

      const initial_opacity = await opacity_of(label)
      await expect(toggle_button).toHaveAttribute(`aria-label`, /Hide .+ atoms/)
      expect(await opacity_of(toggle_button)).toBe(0) // revealed only on hover

      await expect_canvas_changed_by(canvas, async () => {
        await first_item.hover()
        await expect.poll(() => opacity_of(toggle_button)).toBeGreaterThan(0)
        await toggle_button.click()
        await expect(label).toHaveClass(/hidden/)
      })

      // CSS transitions .element-legend label.hidden to opacity 0.4
      await expect(async () => {
        const hidden_opacity = await opacity_of(label)
        expect(hidden_opacity).toBeLessThan(initial_opacity)
        expect(hidden_opacity).toBeGreaterThan(0.3)
        expect(hidden_opacity).toBeLessThan(0.5)
      }).toPass({ timeout: 2000 })

      // element-hidden keeps the button visible once the pointer leaves
      await page.mouse.move(0, 0)
      await expect(toggle_button).toHaveClass(/element-hidden/)
      await expect.poll(() => opacity_of(toggle_button)).toBeGreaterThan(0.9)

      // Hidden state persists through control pane interactions
      const controls_checkbox = page.locator(
        `label:has-text("Controls Open") input[type="checkbox"]`,
      )
      await controls_checkbox.check()
      await controls_checkbox.uncheck()
      await expect(label).toHaveClass(/hidden/)

      await expect_canvas_changed_by(canvas, async () => {
        await first_item.hover()
        await toggle_button.click()
        await expect(label).not.toHaveClass(/hidden/)
      })
    },
  )
})

test.describe(`Edit Atoms Mode`, { tag: `@webgl` }, () => {
  test.beforeEach(async ({ page }) => {
    await goto_structure_test(page, always_controls_url)
  })

  // class-scoped: the camera-flight pane has its own "Undo flight edit" button
  const undo_redo_btns = (structure_div: Locator) => ({
    undo: structure_div.locator(`button.undo-redo-btn[aria-label^="Undo"]`),
    redo: structure_div.locator(`button.undo-redo-btn[aria-label^="Redo"]`),
  })

  test(`undo/redo exists only in edit-atoms mode and tracks an atom deletion`, async ({
    page,
  }) => {
    const structure_div = page.locator(`#test-structure`)
    const { undo: undo_btn, redo: redo_btn } = undo_redo_btns(structure_div)

    await test.step(`undo/redo buttons appear on entering edit-atoms mode`, async () => {
      await expect(undo_btn).toHaveCount(0)
      await enter_edit_atoms_mode(page)
      await expect(undo_btn).toBeVisible()
    })

    await test.step(`empty edit-atoms undo redo shortcuts are not canceled`, async () => {
      for (const init of [
        { key: `z`, [primary_modifier]: true },
        { key: `y`, [primary_modifier]: true },
        { key: `z`, [primary_modifier]: true, shiftKey: true },
      ]) {
        await expect(dispatch_cancelable_keydown(structure_div, init)).resolves.toBe(true)
      }
    })

    await test.step(`deleting a selected atom enables undo, then redo via buttons and shortcuts`, async () => {
      await expect(undo_btn).toBeDisabled()
      await expect(redo_btn).toBeDisabled()
      await expect(structure_div.locator(`.history-count`)).toHaveCount(0)

      await page.locator(`[data-testid="btn-select-site-0"]`).click()
      await structure_div.focus()
      await page.keyboard.press(`Delete`)

      await expect(structure_div.locator(`.history-count`).first()).toHaveText(`1`)
      await expect(undo_btn).toBeEnabled()
      await undo_btn.click({ force: true })
      await expect(redo_btn).toBeEnabled()

      // Redo via keyboard puts the deletion back on the undo stack, undo via keyboard pops it
      await structure_div.focus()
      await page.keyboard.press(`${primary_modifier_key}+y`)
      await expect(undo_btn).toBeEnabled()
      await expect(redo_btn).toBeDisabled()
      await page.keyboard.press(`${primary_modifier_key}+z`)
      await expect(redo_btn).toBeEnabled()
    })

    await test.step(`canvas clicks keep edit mode; leaving it removes the buttons`, async () => {
      await structure_div.locator(`canvas`).click({ position: { x: 50, y: 50 }, force: true })
      await expect(undo_btn).toBeVisible()

      // Switch back to distance mode via the dropdown
      await structure_div.getByRole(`button`, { name: `Measure / Edit` }).click()
      const distance_option = structure_div
        .locator(`.view-mode-option`)
        .filter({ hasText: `Distance` })
      await expect(distance_option).toBeVisible()
      await distance_option.click()
      await expect(undo_btn).toHaveCount(0)
    })
  })
})

test.describe(`Multi-side view (2x2 grid)`, () => {
  test.beforeEach(async ({ page }) => {
    await goto_structure_test(page, always_controls_url)
  })

  test(
    `toggle splits canvas into 4 viewports and back`,
    { tag: `@webgl` },
    async ({ page }) => {
      // a frame here draws all 4 panes, slowly on a software GPU under load
      test.setTimeout(IS_CI ? 180_000 : 120_000)
      // room for the whole viewer and its legend, whose mode toggle activate_viewer waits on
      // (at 1280x720 the viewer's bottom is cut off and on CI the toggle never fades in)
      await page.setViewportSize({ width: 1400, height: 1200 })
      const structure_div = page.locator(`#test-structure`)
      const cells = structure_div.locator(`.viewport-cell`)
      const multi_stage = structure_div.locator(`.viewport-stage.multi`)

      // Handle spread on screen, which scales with the gizmo box — the only way to measure a
      // gizmo with no DOM element. Hover first since it draws only while the viewer is active.
      const gizmo_span = async (canvas: Locator): Promise<number> => {
        await activate_viewer(page, canvas)
        const hits = await settled_gizmo_handles(canvas)
        const x_values = hits.map((hit) => hit.x)
        const y_values = hits.map((hit) => hit.y)
        return Math.max(
          Math.max(...x_values) - Math.min(...x_values),
          Math.max(...y_values) - Math.min(...y_values),
        )
      }

      // Single view: one viewport cell, no grid
      await expect(cells).toHaveCount(1)
      await expect(multi_stage).toHaveCount(0)
      const single_span = await gizmo_span(structure_div.locator(`canvas`).first())

      await select_structure_layout(structure_div, `3D multi-view grid`)

      await expect(structure_div).toHaveClass(/multi-view/)
      await expect(multi_stage).toBeVisible()
      await expect(cells).toHaveCount(4)
      await expect(multi_stage.locator(`canvas`)).toHaveCount(4)
      await expect(structure_div.locator(`.viewport-label`)).toHaveText([
        `Perspective`,
        `Front`,
        `Top`,
        `Right`,
      ])

      // Each pane occupies roughly a quarter of the viewer (clearly smaller than full width)
      const wrapper_box = await require_bbox(structure_div, `structure wrapper`)
      for (let pane_idx = 0; pane_idx < 4; pane_idx++) {
        await expect(async () => {
          const { width } = await require_bbox(
            cells.nth(pane_idx),
            `viewport cell ${pane_idx}`,
          )
          expect(width).toBeLessThan(wrapper_box.width * 0.75)
          expect(width).toBeGreaterThan(50)
        }).toPass({ timeout: EXPECT_TIMEOUT })
      }

      // Panes are ~half the viewer, so StructureViewport hands them a smaller gizmo. Ties
      // responsive_gizmo_size (unit-tested) to what renders, now that the old `.responsive-gizmo`
      // DOM box is gone with three-viewport-gizmo's HTML overlay.
      const pane_span = await gizmo_span(multi_stage.locator(`canvas`).first())
      expect(pane_span).toBeLessThan(single_span * 0.8)

      // Toggle back to single view
      await select_structure_layout(structure_div, `3D single view`)
      await expect(structure_div).not.toHaveClass(/multi-view/)
      await expect(multi_stage).toHaveCount(0)
      await expect(cells).toHaveCount(1)
      await expect(structure_div.locator(`canvas`)).toHaveCount(1)
    },
  )

  // Picking the grid from the layout menu removed the open (top-layer) menu under the pointer,
  // and Chromium then never re-hovered the viewer, so its hover-only chrome stayed hidden
  // (close_before_removal hides the menu first). Only DOM hit-testing here, so CI runs it too.
  test(`active pane raises overlays over a clipped canvas; legend controls stay interactive`, async ({
    page,
  }) => {
    const webgpu_errors = collect_webgpu_errors(page)
    const structure_div = page.locator(`#test-structure`)
    await select_structure_layout(structure_div, `3D multi-view grid`)
    // elementFromPoint only sees the viewport, and the legend row sits below the fold
    await structure_div.evaluate((element) => element.scrollIntoView({ block: `center` }))
    const cells = structure_div.locator(`.viewport-cell`)
    await expect(cells).toHaveCount(4)
    await cells.nth(0).hover({ position: { x: 20, y: 20 } })
    await expect(cells.nth(0)).toHaveClass(/active/)
    await expect(cells.nth(0)).toHaveCSS(`overflow`, `visible`)
    await expect(cells.nth(0)).toHaveCSS(`z-index`, `1`)
    await expect(cells.nth(0).locator(`canvas`).locator(`..`)).toHaveCSS(`overflow`, `hidden`)
    await cells.nth(3).hover({ position: { x: 20, y: 20 } })
    await expect(cells.nth(3)).toHaveClass(/active/)
    await expect(cells.nth(3)).toHaveCSS(`z-index`, `1`)

    const receives_pointer_at_center = (locator: Locator): Promise<boolean> =>
      locator.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const topmost = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        )
        return topmost !== null && element.contains(topmost)
      })

    const cell_select = structure_div.locator(`.cell-select`)
    const cell_toggle = cell_select.locator(`.toggle-btn`)
    const element_badge = structure_div.locator(`.atom-legend .legend-item label`).first()
    await expect(cell_select).toHaveCSS(`opacity`, `1`)
    expect(await receives_pointer_at_center(cell_toggle)).toBe(true)
    expect(await receives_pointer_at_center(element_badge)).toBe(true)
    await cell_toggle.click() // the menu opens only on click
    await expect(cell_select.locator(`.dropdown`)).toBeVisible()
    expect(webgpu_errors).toEqual([]) // the switch shrinks the active pane under its gizmo
  })

  test(`layout menu, g shortcut and viewer size switch between grid and single view`, async ({
    page,
  }) => {
    const structure_div = page.locator(`#test-structure`)
    const cells = structure_div.locator(`.viewport-cell`)

    await test.step(`repeated toggling settles on the right canvas count without leaking contexts`, async () => {
      for (let cycle = 0; cycle < 3; cycle++) {
        await select_structure_layout(structure_div, `3D multi-view grid`)
        await expect(cells).toHaveCount(4)
        await expect(structure_div.locator(`.viewport-stage.multi canvas`)).toHaveCount(4)
        await select_structure_layout(structure_div, `3D single view`)
        await expect(cells).toHaveCount(1)
        await expect(structure_div.locator(`canvas`)).toHaveCount(1)
      }
    })

    await test.step(`g toggles between grid and single view`, async () => {
      await structure_div.focus() // viewer must be focused to receive the shortcut
      await expect(cells).toHaveCount(1)

      // the chord is the browser's; only the plain letter is ours
      await page.keyboard.press(`${primary_modifier_key}+g`)
      await expect(structure_div).not.toHaveClass(/multi-view/)

      await page.keyboard.press(`g`)
      await expect(structure_div).toHaveClass(/multi-view/)
      await expect(cells).toHaveCount(4)

      await page.keyboard.press(`g`)
      await expect(structure_div).not.toHaveClass(/multi-view/)
      await expect(cells).toHaveCount(1)

      // A real click leaves the viewer focused *and* hovered, so the root handler and the
      // window forwarder both see the key. Without a guard it would double-toggle.
      await structure_div.click()
      await page.keyboard.press(`g`)
      await expect(structure_div).toHaveClass(/multi-view/)
    })

    // last: resizes the viewer
    await test.step(`collapses and restores multi-view across its responsive size threshold`, async () => {
      const layout_button = structure_div.getByRole(`button`, { name: /^View layout:/ })
      await expect(layout_button).toBeVisible()
      await select_structure_layout(structure_div, `3D multi-view grid`)
      await expect(structure_div).toHaveClass(/multi-view/)

      await set_viewer_size(structure_div, 599, 399)
      await expect(layout_button).toHaveCount(0)
      await expect(structure_div).not.toHaveClass(/multi-view/)

      await set_viewer_size(structure_div, 800, 600)
      await expect(layout_button).toBeVisible()
      await expect(structure_div).toHaveClass(/multi-view/)
    })
  })
})

// A host replacing a deep-$state structure every frame (an animation loop) must not keep the
// replaced ones alive: reading through each one's site proxies once retained ~14 MB per swap
// at 2k sites. Both heaps are measured after forced GC, so the margin is far below one leak.
test(`replaced structures are collected`, async ({ page }) => {
  await goto_structure_test(page)
  const swap = (n_swaps: number) =>
    page.evaluate(async (count) => {
      const [side, cell] = [13, 39] // 2197 sites
      const lattice = {
        matrix: [
          [cell, 0, 0],
          [0, cell, 0],
          [0, 0, cell],
        ],
        pbc: [true, true, true],
        a: cell,
        b: cell,
        c: cell,
        alpha: 90,
        beta: 90,
        gamma: 90,
        volume: cell ** 3,
      }
      for (let idx = 0; idx < count; idx++) {
        const sites = Array.from({ length: side ** 3 }, (_, site_idx) => {
          const abc = [
            site_idx % side,
            Math.floor(site_idx / side) % side,
            Math.floor(site_idx / side ** 2),
          ].map((step) => step / side + (idx % 10) / 1000)
          const species = [{ element: `Cu`, occu: 1, oxidation_state: 0 }]
          const xyz = abc.map((frac) => frac * cell)
          return { species, abc, xyz, label: `Cu`, properties: { force: [0, 0, 0.1] } }
        })
        globalThis.dispatchEvent(
          new CustomEvent(`set-structure`, { detail: { structure: { lattice, sites } } }),
        )
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
    }, n_swaps)
  const session = await page.context().newCDPSession(page)
  const heap_mb = async () => {
    for (let pass = 0; pass < 3; pass++) await session.send(`HeapProfiler.collectGarbage`)
    return (await session.send(`Runtime.getHeapUsage`)).usedSize / 1e6
  }
  await swap(5) // warm up caches and compiled code
  const before = await heap_mb()
  await swap(10)
  // grows under 1 MB, while the leak added ~14 MB per swap
  expect(await heap_mb()).toBeLessThan(before + 15)
})
