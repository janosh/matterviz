import { expect, type Locator, type Page, test } from '@playwright/test'
import {
  canvas_center,
  canvas_screenshot,
  contrasts_with_covered,
  EXPECT_TIMEOUT,
  expect_inside,
  goto_hydrated,
  IS_CI,
  mouse_drag,
  open_settings_pane,
  require_bbox,
  select_view_layout,
  set_input_value,
  wait_for_canvas_rendered,
  webgl_on_ci_for_tagged,
  expect_canvas_changed,
} from './helpers.ts'

webgl_on_ci_for_tagged()

const ISO_URL = `/structure/isosurface?file=Si-CHGCAR.gz`

async function wait_for_isosurface(page: Page, url = ISO_URL) {
  await goto_hydrated(page, url)
  await expect(page.locator(`text=Grid:`)).toBeVisible({ timeout: 15_000 })
}

async function open_slice_view(page: Page) {
  await select_view_layout(page, `2D cross-section`)
  const slice = page.getByTestId(`volume-slice`)
  await expect(slice).toBeVisible()
  await open_settings_pane(page)
  return slice
}

// Drag from a locator's center (scrolled into view first) by a given offset
async function drag_from(page: Page, locator: Locator, delta_x: number, delta_y: number) {
  const { x: coord_x, y: coord_y } = await canvas_center(locator)
  await mouse_drag(page, [coord_x, coord_y], [coord_x + delta_x, coord_y + delta_y])
}

for (const { width, height, columns, fullscreen_columns } of [
  { width: 1600, height: 900, columns: 3, fullscreen_columns: 3 },
  { width: 390, height: 844, columns: 1, fullscreen_columns: 2 },
]) {
  test(`render-mode gallery at ${width}px keeps all six panes inline and fullscreen`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height })
    let volume_requests = 0
    page.on(`request`, (request) => {
      if (request.url().endsWith(`/caffeine-LUMO.cube.gz`)) volume_requests++
    })
    await wait_for_isosurface(page)
    if (width === 1600) {
      // The main viewer carries the page's 1400px width cap directly.
      const main_viewer = page.locator(`.structure.bleed-1400`)
      const fullscreen_button = main_viewer.locator(`.fullscreen-btn`)
      await fullscreen_button.click()
      await expect.poll(() => main_viewer.boundingBox()).toEqual({ x: 0, y: 0, width, height })
      await fullscreen_button.click()
    }
    const gallery = page.getByRole(`region`, { name: `Caffeine LUMO render modes` })
    await gallery.scrollIntoViewIfNeeded()
    const viewer = gallery.getByRole(`application`, { name: `Structure viewer` })
    const stage = viewer.locator(`.viewport-stage.multi`)
    const column_count = () =>
      stage.evaluate(
        (element) => getComputedStyle(element).gridTemplateColumns.split(` `).length,
      )
    await expect(stage.locator(`canvas`)).toHaveCount(6, { timeout: EXPECT_TIMEOUT })
    await expect.poll(column_count).toBe(columns)
    // Each shared edge occupies just the gutter, including the active pane's highlight.
    await expect(stage).toHaveCSS(`gap`, `1px`)
    for (const cell of await stage.locator(`.viewport-cell`).all()) {
      await expect(cell).toHaveCSS(`border-width`, `0px`)
      await expect(cell).toHaveCSS(`outline-width`, `1px`)
    }
    await viewer.locator(`.fullscreen-btn`).click()
    await expect(gallery.locator(`:fullscreen`)).toBeVisible()
    await expect.poll(column_count).toBe(fullscreen_columns)
    await expect(stage.locator(`canvas`)).toHaveCount(6)
    expect(
      await viewer.evaluate((element) => [element.clientWidth, element.clientHeight]),
    ).toEqual([width, height])
    expect(volume_requests).toBe(1)
  })
}

test.describe(`Isosurface page`, () => {
  test.describe.configure({ mode: `serial` })

  test.beforeEach(async ({ page }) => {
    await wait_for_isosurface(page)
  })

  test(`settings pane: search trigger clears the first header, volume controls, drag and resize`, async ({
    page,
  }) => {
    const pane = await open_settings_pane(page)
    await test.step(`search trigger clears the first header`, async () => {
      // The collapsed search magnifier is pinned to the pane's top-right corner and used to
      // cover the Volumetric data header's `isosurface` subtitle
      const trigger = await require_bbox(pane.getByRole(`button`, { name: `Search settings` }))
      const header = await require_bbox(
        pane.locator(`details.settings-group > summary`).first(),
      )
      expect(trigger.y + trigger.height).toBeLessThanOrEqual(header.y)
    })

    await test.step(`periodic volumes get a halo slider`, async () => {
      const halo_slider = pane.locator(`label:has-text("Halo") input[type="range"]`)
      await expect(halo_slider).toBeVisible()
      await expect(halo_slider).toHaveValue(`0`)
    })

    await test.step(`dragging exposes reset and close`, async () => {
      const tab = pane.locator(`.control-tab`)
      const reset = tab.getByRole(`button`, { name: `Reset pane position`, exact: true })
      await expect(tab.locator(`.drag-handle`)).toBeVisible()
      await expect(reset).toBeHidden()
      await drag_from(page, tab.locator(`.drag-handle`), 20, 20)
      await expect(reset).toBeVisible()
      await expect(tab.getByRole(`button`, { name: `Close pane`, exact: true })).toBeVisible()
      await reset.click()
      await expect(pane).toBeVisible()
    })

    await test.step(`resize grip resizes and resets`, async () => {
      const grip = pane.locator(`.resize-grip`)
      await expect(grip).toBeVisible()
      const initial_box = await require_bbox(pane)
      await drag_from(page, grip, 100, 0)
      await expect(pane).toBeVisible()
      expect((await require_bbox(pane)).width).toBeGreaterThan(initial_box.width + 50)

      // The gutter beneath the grip owns the dblclick-to-reset (the grip itself is a
      // decorative overlay with pointer-events: none). Dispatched rather than synthesized:
      // the gutter's pointerdown takes pointer capture, and Chromium then never emits the
      // dblclick for a real double-click, though one from a user does reset the pane.
      await pane.locator(`[data-resize-edge="right"]`).dispatchEvent(`dblclick`)
      expect(await pane.evaluate((element) => element.style.width)).toBe(``)
    })
  })

  // these read canvas pixels, which CI's WebGPU presents too late for (see webgl_on_ci_for_tagged)
  test.describe(`Volumetric slices`, { tag: `@webgl` }, () => {
    test(`split layout shows the 3D view beside the slice and marks its plane`, async ({
      page,
    }) => {
      test.setTimeout(IS_CI ? 120_000 : 90_000)
      await select_view_layout(page, `3D + 2D cross-section`)
      const stage = page.locator(`.viewport-stage.split`)
      const slice = stage.getByTestId(`volume-slice`)
      await wait_for_canvas_rendered(slice.locator(`canvas`))
      // the 3D canvas comes first, left of the cross-section
      const scene_canvas = stage.locator(`canvas`).first()
      await wait_for_canvas_rendered(scene_canvas)
      const [scene_box, slice_box] = await Promise.all(
        [scene_canvas, slice].map((locator) => require_bbox(locator)),
      )
      expect(scene_box.x + scene_box.width).toBeLessThanOrEqual(slice_box.x + 1)
      await expect(page).toHaveURL(/[?&]view=split(?:&|$)/)

      // hiding the plane repaints the 3D scene; the toggle only exists in split mode
      const pane = await open_settings_pane(page)
      const plane_toggle = pane.getByRole(`checkbox`, { name: `Show slice plane in 3D` })
      await expect(plane_toggle).toBeChecked()
      const with_plane = await canvas_screenshot(scene_canvas)
      await plane_toggle.uncheck()
      await expect_canvas_changed(scene_canvas, with_plane)
    })

    test(`keeps the slice's proportions, overlays contrast with what they cover`, async ({
      page,
    }) => {
      test.setTimeout(IS_CI ? 120_000 : 90_000)
      // narrow enough for the slice to lie under every overlay
      await page.setViewportSize({ width: 640, height: 900 })
      await select_view_layout(page, `2D cross-section`)
      const slice = page.getByTestId(`volume-slice`)
      const canvas = slice.locator(`canvas`)
      const viewer = page.locator(`.structure`).filter({ has: slice })
      const colorbar = slice.locator(`.slice-colorbar`)
      await wait_for_canvas_rendered(canvas)

      const [viewer_box, canvas_box, colorbar_box] = await Promise.all(
        [viewer, canvas, colorbar].map((locator) => require_bbox(locator)),
      )
      expect(canvas_box.width).toBeCloseTo(viewer_box.width, 0)
      expect(canvas_box.height).toBeCloseTo(viewer_box.height, 0)
      await expect(canvas).toHaveCSS(`object-fit`, `contain`)
      expect(colorbar_box.width).toBeGreaterThan(colorbar_box.height)
      expect(colorbar_box.x - canvas_box.x).toBeLessThanOrEqual(20)
      expect(colorbar_box.y - canvas_box.y).toBeLessThanOrEqual(50)

      const position_control = slice.locator(`.slice-position-control`)
      const position_slider = position_control.getByRole(`slider`)
      await page.mouse.move(0, 0)
      await expect(position_control).toHaveCSS(`opacity`, `0`)
      await page.mouse.move(canvas_box.x + canvas_box.width / 2, canvas_box.y + 20)
      await expect(position_control).toHaveCSS(`opacity`, `1`)
      const control_box = await require_bbox(position_control)
      expect(colorbar_box.y + colorbar_box.height).toBeLessThanOrEqual(control_box.y)

      // no overlay has a box behind it: each is black or white, as the pixels it covers need
      const viewer_chrome = `.slice-colorbar, .slice-position-control, .demo-overlay-label, .control-buttons`
      const overlays = viewer.locator(
        `.slice-colorbar .label, .slice-colorbar .tick-label, .slice-position-control > span, ` +
          `.demo-overlay-label, .control-buttons > button, .control-buttons > .view-mode-control > button`,
      )
      const styles = await overlays.evaluateAll((nodes) =>
        nodes.map((node) => {
          const { color, backgroundColor } = getComputedStyle(node)
          return { color, backgroundColor }
        }),
      )
      expect(new Set(styles.map(({ backgroundColor }) => backgroundColor))).toEqual(
        new Set([`rgba(0, 0, 0, 0)`]),
      )
      expect(new Set(styles.map(({ color }) => color))).toEqual(
        new Set([`rgb(0, 0, 0)`, `rgb(255, 255, 255)`]),
      )
      const contrasts = await contrasts_with_covered(page, overlays, viewer_chrome)
      expect(Math.min(...contrasts)).toBeGreaterThan(4)

      for (const overlay of [
        colorbar,
        viewer.locator(`section.control-buttons`),
        page.locator(`.demo-overlay-label`),
      ]) {
        expect_inside(await require_bbox(overlay, `slice overlay`), canvas_box)
      }

      const original_slice = await canvas_screenshot(canvas)
      await position_slider.fill(`0.75`)
      await expect(position_slider).toHaveValue(`0.75`)
      await expect_canvas_changed(canvas, original_slice)

      await page.getByRole(`button`, { name: /^View layout:/ }).click()
      const selected_color = await page
        .getByRole(`button`, { name: `2D cross-section`, exact: true })
        .evaluate((element) => getComputedStyle(element).color)
      for (const name of [`2D cross-section`, `3D single view`]) {
        const option = page.getByRole(`button`, { name, exact: true })
        await option.hover()
        expect(await option.evaluate((element) => getComputedStyle(element).color)).toBe(
          selected_color,
        )
      }

      await expect(page).toHaveURL(/[?&]view=slice(?:&|$)/)
      await page.reload({ waitUntil: `networkidle` })
      await expect(page.getByTestId(`volume-slice`)).toBeVisible({ timeout: 15_000 })
    })

    test(`switches between HKL, Cartesian, filled, and contour views; Miller input stays responsive`, async ({
      page,
    }) => {
      test.setTimeout(IS_CI ? 180_000 : 75_000)
      const slice = await open_slice_view(page)
      const canvas = slice.locator(`canvas`)
      await wait_for_canvas_rendered(canvas)
      expect(Number(await canvas.getAttribute(`width`))).toBeGreaterThanOrEqual(1024)

      await test.step(`Miller input stays responsive at high slice resolution`, async () => {
        const input = page.getByRole(`textbox`, { name: `hkl` })
        await input.fill(`11`)
        const initial_image = await canvas_screenshot(canvas)
        const update_ms = await input.evaluate(async (input_element) => {
          const input_node = input_element as HTMLInputElement
          const start = performance.now()
          input_node.value += `0`
          input_node.dispatchEvent(new Event(`input`, { bubbles: true }))
          await Promise.resolve()
          return performance.now() - start
        })

        expect(update_ms).toBeLessThan(100)
        await expect_canvas_changed(canvas, initial_image)
        await expect(input).toHaveValue(`110`)
      })

      await page.getByLabel(`Slice plane mode`).selectOption(`cartesian`)
      await expect(page.getByLabel(`Cartesian point x`)).toBeVisible()
      await page.getByRole(`button`, { name: `XY`, exact: true }).click()
      await expect(page.getByLabel(`Cartesian normal z`)).toHaveValue(`1`)
      await wait_for_canvas_rendered(canvas)
      const filled = await canvas_screenshot(canvas)

      await page.getByLabel(`Slice rendering mode`).selectOption(`contours`)
      // Contour strokes are drawn across animation frames; allow CI headroom.
      await expect_canvas_changed(canvas, filled, EXPECT_TIMEOUT * 2)
      await page.getByLabel(`Slice rendering mode`).selectOption(`filled`)
      await expect(page.getByLabel(`Slice colormap`)).toBeVisible()
      await page.getByLabel(`Slice colormap`).selectOption(`interpolateViridis`)
      await expect(canvas).toBeVisible()

      await select_view_layout(page, `3D single view`)
      await expect(slice).not.toBeVisible()
    })
  })
})

// Issues #477/#478: ELF values are shown as stored and one select flips spin channels
test(`spin-polarized ELFCAR shows ELF ranges and switches a surface between spins`, async ({
  page,
}) => {
  await wait_for_isosurface(page, `/structure/isosurface?file=pymatgen-ELFCAR.gz`)
  const pane = await open_settings_pane(page)
  const groups = pane.locator(`.volume-group`)
  await expect(groups.locator(`.volume-label`)).toHaveText([
    /ELF \(spin up\)$/,
    /ELF \(spin down\)$/,
  ])
  // file maxima are 8.6848E-01 in both blocks
  await expect(groups.locator(`.volume-range`)).toHaveText([/–0\.868$/, /–0\.868$/])
  const surface_of = pane.getByRole(`combobox`, { name: `Surface of` })
  const isovalue = await groups.first().locator(`.layer-value`).first().textContent()
  await surface_of.selectOption({
    label: (await groups.nth(1).locator(`.volume-label`).textContent()) ?? ``,
  })
  await expect(groups.nth(0).locator(`.layer-row`)).toHaveCount(0)
  // both channels span the same range, so the surface keeps its isovalue
  await expect(groups.nth(1).locator(`.layer-value`).first()).toHaveText(isovalue ?? ``)
})

// loads hBN-CHGCAR, so it sits outside the describe above, whose beforeEach would load Si first
test(
  `masks pixels outside an oblique triclinic cross-section`,
  { tag: `@webgl` },
  async ({ page }) => {
    await wait_for_isosurface(page, `/structure/isosurface?file=hBN-CHGCAR.gz`)
    const slice = await open_slice_view(page)
    await page.getByLabel(`Slice plane mode`).selectOption(`cartesian`)
    for (const axis of [`x`, `y`, `z`]) {
      await set_input_value(page.getByLabel(`Cartesian normal ${axis}`), `1`)
    }
    const canvas = slice.locator(`canvas`)
    await wait_for_canvas_rendered(canvas)

    const alpha_values = await canvas.evaluate((canvas_element) => {
      const canvas_node = canvas_element as HTMLCanvasElement
      const pixels = canvas_node
        .getContext(`2d`)
        ?.getImageData(0, 0, canvas_node.width, canvas_node.height).data
      return pixels
        ? Array.from(
            { length: pixels.length / 4 },
            (_, pixel_idx) => pixels[pixel_idx * 4 + 3],
          )
        : []
    })
    expect(alpha_values).toContain(0)
    expect(alpha_values.some(Boolean)).toBe(true)
  },
)

// Isosurfaces rebuild a frame (or a worker round trip) after their settings change. A PNG
// export started right after an isovalue edit used to encode the previous surfaces.
test(`PNG export waits for the surface of a just-changed isovalue @source`, async ({
  page,
}) => {
  await wait_for_isosurface(page)
  await open_settings_pane(page)
  const surface_ids = () =>
    page.evaluate(() => (Reflect.get(globalThis, `surface_ids`) as () => string[])())
  await page.evaluate(async () => {
    const module_path = `/src/lib/scene/capture.ts`
    const { scene_registry } = await import(/* @vite-ignore */ module_path)
    const canvas = document.querySelector(`.structure-fullscreen-root canvas`)
    Reflect.set(globalThis, `surface_ids`, () => {
      const ids: string[] = []
      scene_registry
        .get(canvas)
        ?.scene.traverse(
          (node: { isMesh?: boolean; geometry?: { type: string; uuid: string } }) => {
            if (node.isMesh && node.geometry?.type === `BufferGeometry`)
              ids.push(node.geometry.uuid)
          },
        )
      return ids
    })
  })
  await expect.poll(async () => (await surface_ids()).length).toBeGreaterThan(0)
  const { before, encoded } = await page.evaluate(async () => {
    const module_path = `/src/lib/scene/capture.ts`
    const { canvas_to_png_blob } = await import(/* @vite-ignore */ module_path)
    const canvas = document.querySelector<HTMLCanvasElement>(
      `.structure-fullscreen-root canvas`,
    )
    const slider = document.querySelector<HTMLInputElement>(`input[aria-label="Isovalue"]`)
    if (!canvas || !slider) throw new Error(`Missing structure canvas or isovalue slider`)
    const ids = Reflect.get(globalThis, `surface_ids`) as () => string[]
    let encoded_ids: string[] = []
    const to_blob = canvas.toBlob.bind(canvas)
    canvas.toBlob = (...args) => {
      encoded_ids = ids()
      to_blob(...args)
    }
    const previous_ids = ids()
    const [value, max] = [Number(slider.value), Number(slider.max)]
    slider.value = String(value + (max - value) / 4)
    slider.dispatchEvent(new Event(`input`, { bubbles: true }))
    await canvas_to_png_blob(canvas, 72)
    return { before: previous_ids, encoded: encoded_ids }
  })
  expect(encoded.length).toBeGreaterThan(0)
  expect(encoded).not.toEqual(before)
  expect(encoded).toEqual(await surface_ids())
})
