import { expect, type Page, test } from '@playwright/test'
import type { Buffer } from 'node:buffer'
import {
  canvas_box,
  canvas_center,
  canvas_screenshot,
  collect_console_errors,
  decode_canvas_png,
  dispatch_cancelable_keydown,
  drag_canvas,
  goto_structure_test,
  rendered_instance_counts,
  require_bbox,
  primary_modifier,
  primary_modifier_key,
  set_scene_props,
  set_structure,
  structure_canvas,
  wait_for_3d_canvas,
  webgl_on_ci_for_tagged,
  expect_canvas_changed,
  expect_canvas_changed_by,
  open_settings_pane,
  test_without_errors,
  zoom_wheel,
} from '../helpers.ts'

webgl_on_ci_for_tagged()

const count_canvas_content_pixels = async (
  page: Page,
  screenshot: Buffer,
): Promise<number> => {
  const decoded_png = await decode_canvas_png(page, screenshot)
  try {
    return await decoded_png.evaluate(({ data, background }) => {
      let content_pixels = 0
      for (let pixel_idx = 0; pixel_idx < data.length; pixel_idx += 4) {
        const max_channel_delta = Math.max(
          Math.abs(data[pixel_idx] - background[0]),
          Math.abs(data[pixel_idx + 1] - background[1]),
          Math.abs(data[pixel_idx + 2] - background[2]),
        )
        if (max_channel_delta > 12) content_pixels += 1
      }
      return content_pixels
    })
  } finally {
    await decoded_png.dispose()
  }
}

const get_structure_bonds = (page: Page) =>
  page.evaluate(() => (globalThis as Record<string, unknown>).structure_bonds)
const expect_bonds = (page: Page, expected: unknown) =>
  expect.poll(() => get_structure_bonds(page)).toEqual(expected)
// the sole bond of a two-site structure
const bond_0_1 = (order: number) => [{ site_idx_1: 0, site_idx_2: 1, order }]

const click_canvas_center = async (
  page: Page,
  button: `left` | `right` = `left`,
): Promise<void> => {
  const center = await canvas_center(structure_canvas(page))
  await page.mouse.click(center.x, center.y, { button })
}

const select_atom_label_with_keyboard = async (
  page: Page,
  label_text: string,
  occurrence: `first` | `last` = `last`,
): Promise<void> => {
  const labels = page.locator(`#test-structure .atom-label`).filter({ hasText: label_text })
  const label = labels[occurrence]()
  await expect(label).toBeVisible()
  await label.press(`Enter`)
}

// edit-bonds UI shared by the tests below
const bond_menu = (page: Page) => page.locator(`#test-structure .bond-context-menu`)
const bond_order_select = (page: Page) =>
  page.locator(`#test-structure .bond-edit-toolbar select`)
const reset_bond_edits = (page: Page) =>
  page.getByRole(`button`, { name: `Reset selection and bond edits` }).click()
const undo_bond_edit = (page: Page) =>
  page.getByRole(`button`, { name: `Undo bond edit (Cmd/Ctrl+Z)` }).click()

const set_structure_bonds = (page: Page, bonds: unknown) =>
  page.evaluate((next_bonds) => {
    window.dispatchEvent(new CustomEvent(`set-bonds`, { detail: { bonds: next_bonds } }))
  }, bonds)

// === Structure factories ===
type Site = {
  species: { element: string; occu: number; oxidation_state?: number }[]
  abc: number[]
  xyz: number[]
  label: string
  properties: Record<string, never>
}
const make_site = (
  element: string,
  xyz: number[],
  abc = xyz,
  label = `${element}1`,
): Site => ({
  species: [{ element, occu: 1 }],
  abc,
  xyz,
  label,
  properties: {},
})
const cubic_10 = {
  matrix: [
    [10, 0, 0],
    [0, 10, 0],
    [0, 0, 10],
  ],
  pbc: [true, true, true],
  a: 10,
  b: 10,
  c: 10,
  alpha: 90,
  beta: 90,
  gamma: 90,
  volume: 1000,
}
const dispatch_structure = (
  page: Page,
  structure: {
    sites: Site[]
    lattice?: typeof cubic_10
    properties?: Record<string, unknown>
  },
  scene_props: Record<string, unknown>,
) => set_structure(page, { properties: {}, ...structure }, scene_props)

const front_camera = { camera_position: [0, 0, 8], camera_target: [0, 0, 0] }
const labelled = { show_site_labels: true, site_label_offset: [0, 0, 0] }
// bonding threshold that never auto-detects a bond
const unbonded = { bonding_options: { electroneg_ratio: { strength_threshold: 10 } } }

// CO2 (O=C=O) molecule with NO explicit bonds: the electroneg_ratio bonding strategy
// auto-detects two C-O connectivity bonds. With auto_bond_order OFF they render single
// (1 cylinder each); ON, perception relabels both as double (2 cylinders each). Shifted so
// the C-O1 bond midpoint is at the world origin (canvas center).
const dispatch_co2 = (page: Page) =>
  dispatch_structure(
    page,
    {
      sites: [
        make_site(`C`, [-0.58, 0, 0]),
        make_site(`O`, [0.58, 0, 0]),
        make_site(`O`, [-1.74, 0, 0], undefined, `O2`),
      ],
    },
    { bond_thickness: 0.25, ...front_camera, show_bonds: `always` },
  )

const two_atom_sites = [
  make_site(`C`, [-0.7, 0, 0], [0, 0, 0]),
  make_site(`O`, [0.7, 0, 0], [0, 0, 0]),
]
const dispatch_two_atom_bond_structure = (page: Page, order: 1 | 2 | 3) =>
  dispatch_structure(
    page,
    { sites: two_atom_sites, properties: { bonds: bond_0_1(order) } },
    { ...front_camera, show_bonds: `always` },
  )
const dispatch_two_atom_unbonded_structure = (page: Page) =>
  dispatch_structure(
    page,
    { sites: two_atom_sites },
    { atom_radius: 2.5, ...unbonded, ...front_camera, show_bonds: `always`, ...labelled },
  )

// C inside a 10 Å cube and O on its x = 0 face (only face atoms get periodic copies), so
// their 1.08 Å bond runs to the O copy at x = 10.08
const dispatch_periodic_image_structure = (
  page: Page,
  {
    bonding_options,
    show_site_labels = false,
  }: { bonding_options: Record<string, unknown>; show_site_labels?: boolean },
) =>
  dispatch_structure(
    page,
    {
      lattice: cubic_10,
      sites: [
        make_site(`C`, [9, 5, 5], [0.9, 0.5, 0.5]),
        make_site(`O`, [0.08, 5, 5], [0.008, 0.5, 0.5]),
      ],
    },
    {
      bond_thickness: 0.25,
      bonding_options,
      // the image bond's midpoint
      camera_position: [9.54, 5, 17],
      camera_target: [9.54, 5, 5],
      show_bonds: `always`,
      ...(show_site_labels ? labelled : {}),
    },
  )

const dispatch_two_image_atom_unbonded_structure = (page: Page) =>
  dispatch_structure(
    page,
    {
      lattice: cubic_10,
      sites: [
        // both on the x = 0 face, so each gets a copy at x + 10 (sites 2 and 3)
        make_site(`C`, [0.03, 5, 5], [0.003, 0.5, 0.5]),
        make_site(`O`, [0.08, 5, 5], [0.008, 0.5, 0.5]),
      ],
    },
    {
      atom_radius: 2.5,
      ...unbonded,
      camera_position: [10.5, 5, 17],
      camera_target: [10.5, 5, 5],
      show_bonds: `always`,
      ...labelled,
    },
  )

// Hide the first legend element and show it again, asserting the scene sheds instances
// while hidden and comes back to exactly what it started with.
const run_hide_restore_cycle = async (page: Page) => {
  await goto_structure_test(page, `/test/structure?source=/structures/mp-756175.json`)
  await set_scene_props(page, { show_bonds: `always` })
  type Counts = Awaited<ReturnType<typeof rendered_instance_counts>>
  const expect_counts = (matcher: (counts: Counts) => void) =>
    expect(async () => matcher(await rendered_instance_counts(page))).toPass({
      timeout: 15_000,
    })

  let all_visible: Counts = { bonds: 0, atoms: 0 }
  await expect_counts((counts) => {
    all_visible = counts
    expect(counts.bonds).toBeGreaterThan(0)
  })

  const legend_item = page.locator(`#test-structure .atom-legend .legend-item`).first()
  const toggle = legend_item.locator(`button.toggle-visibility`)
  await legend_item.hover()
  await toggle.click()
  await expect(legend_item.locator(`label`)).toHaveClass(/hidden/)
  await expect_counts((counts) => {
    expect(counts.bonds).toBeLessThan(all_visible.bonds)
    expect(counts.atoms).toBeLessThan(all_visible.atoms)
  })

  await toggle.click()
  await expect(legend_item.locator(`label`)).not.toHaveClass(/hidden/)
  await expect_counts((counts) => expect(counts).toEqual(all_visible))
}

// From the middle rows of a canvas screenshot: the mean color of the drawn bond in each band of
// its horizontal extent (fractions from its left to its right end)
const bond_band_colors = async (page: Page, screenshot: Buffer, bands: [number, number][]) => {
  const decoded = await decode_canvas_png(page, screenshot)
  try {
    return await decoded.evaluate(({ data, width, height, background }, fractions) => {
      const is_bond_pixel = (red: number, green: number, blue: number) => {
        const chroma = Math.max(red, green, blue) - Math.min(red, green, blue)
        const background_delta = Math.max(
          Math.abs(red - background[0]),
          Math.abs(green - background[1]),
          Math.abs(blue - background[2]),
        )
        return chroma > 15 || background_delta > 12
      }
      let min_x = width
      let max_x = 0
      const coord_y_0 = Math.floor(height * 0.35)
      const coord_y_1 = Math.floor(height * 0.65)
      for (let coord_y = coord_y_0; coord_y < coord_y_1; coord_y++) {
        for (let coord_x = 0; coord_x < width; coord_x++) {
          const idx = (coord_y * width + coord_x) * 4
          if (!is_bond_pixel(data[idx], data[idx + 1], data[idx + 2])) continue
          if (coord_x < min_x) min_x = coord_x
          if (coord_x > max_x) max_x = coord_x
        }
      }
      if (max_x - min_x < 40) {
        throw new Error(`bond bbox too narrow: x=[${min_x},${max_x}]`)
      }
      const mean_bond_rgb = (coord_x_0: number, coord_x_1: number) => {
        let red_sum = 0
        let green_sum = 0
        let blue_sum = 0
        let count = 0
        for (let coord_y = coord_y_0; coord_y < coord_y_1; coord_y++) {
          for (let coord_x = coord_x_0; coord_x < coord_x_1; coord_x++) {
            const idx = (coord_y * width + coord_x) * 4
            const red = data[idx]
            const green = data[idx + 1]
            const blue = data[idx + 2]
            if (!is_bond_pixel(red, green, blue)) continue
            red_sum += red
            green_sum += green
            blue_sum += blue
            count++
          }
        }
        if (count < 50) {
          throw new Error(`too few bond pixels in x=[${coord_x_0},${coord_x_1}): ${count}`)
        }
        return [red_sum / count, green_sum / count, blue_sum / count]
      }
      const span = max_x - min_x
      return fractions.map(([from, to]) =>
        mean_bond_rgb(min_x + Math.floor(span * from), min_x + Math.ceil(span * to) + 1),
      )
    }, bands)
  } finally {
    await decoded.dispose()
  }
}
// Largest difference between two colors over their channels
const channel_diff = (color_1: number[], color_2: number[]): number =>
  Math.max(...color_1.map((channel, idx) => Math.abs(channel - color_2[idx])))

test.describe(`Bond component`, () => {
  test(`hiding an element drops its bonds from the scene @source`, async ({ page }) => {
    await run_hide_restore_cycle(page)
  })

  // Same cycle with the atom sphere's 5292-byte position upload (21x21 vertices of vec3
  // floats) refused the way CI's software WebGPU refuses it under memory pressure.
  // three.webgpu then holds no GPU buffer for that attribute, so disposing the geometry
  // throws out of the Svelte effect teardown that triggered it and abandons the rest of
  // the flush: atoms stay at the hidden element's counts and the rebuilt bond mesh never
  // gets its instance colors. Nothing about that is renderer-specific once an upload
  // fails, so the recovery is asserted on every platform.
  test(`element toggle survives a refused atom upload @source`, async ({ page }) => {
    await page.addInitScript(() => {
      const gpu_device = (
        globalThis as unknown as {
          GPUDevice?: {
            prototype: {
              createBuffer: (desc: { size: number; mappedAtCreation?: boolean }) => unknown
            }
          }
        }
      ).GPUDevice
      if (!gpu_device) return
      const create_buffer = gpu_device.prototype.createBuffer
      gpu_device.prototype.createBuffer = function (desc: {
        size: number
        mappedAtCreation?: boolean
      }) {
        if (desc.size === 5292 && desc.mappedAtCreation) {
          throw new RangeError(`createBuffer failed, size (${desc.size}) is too large`)
        }
        return create_buffer.call(this, desc)
      }
    })
    await run_hide_restore_cycle(page)
  })

  // Running this file locally: the DEFAULT headless run on macOS is useless for any 3D test —
  // chrome-headless-shell pins ANGLE to swiftshader-webgl while WebGPU still asks for a real
  // adapter, so the renderer never inits and most of this file fails for unrelated reasons.
  // Use --headed, or headless with --enable-unsafe-swiftshader --use-webgpu-adapter=swiftshader.
  test.describe(`on the structure test page`, () => {
    let console_errors: string[]
    test.beforeEach(async ({ page }) => {
      console_errors = collect_console_errors(page)
      await goto_structure_test(page)
    })
    // every test below must finish without console errors (skipped ones never asserted this)
    // playwright requires a destructured fixtures arg; `page` is unused but must be named
    test.afterEach(({ page: _page }, test_info) => {
      if (test_info.status !== `skipped`) expect(console_errors).toHaveLength(0)
    })

    // Dark Cs–Pb colors catch double sRGB conversion; a thick horizontal bond exposes its
    // gradient. Matching ends mean Bond.svelte lost its instance-color or cylinder-Y TSL varyings.
    test(
      `bonds blend or split their atoms' colors and survive camera moves`,
      { tag: `@webgl` },
      async ({ page }) => {
        await dispatch_structure(
          page,
          {
            sites: [
              make_site(`Cs`, [-1.2, 0, 0], [0, 0, 0]),
              make_site(`Pb`, [1.2, 0, 0], [0, 0, 0]),
            ],
            properties: { bonds: bond_0_1(1) },
          },
          {
            show_atoms: false,
            bond_thickness: 0.45,
            // Perspective: ortho zoom is sized for the page's default mp-1 cell and does not
            // re-fit when this dimer replaces it, which would shrink the bond to a few pixels.
            camera_projection: `perspective`,
            ...front_camera,
            show_bonds: `always`,
            auto_rotate: 0,
          },
        )
        const canvas = await wait_for_3d_canvas(page, `#test-structure`)
        const initial = await canvas_screenshot(canvas)
        // The bond's two ends, then two bands on one side of its middle and one on the other
        // (seen in perspective past its near end cap, the middle sits at ~0.4 of its extent)
        const bands: [number, number][] = [
          [0, 0.3],
          [0.7, 1],
          [0.08, 0.18],
          [0.2, 0.3],
          [0.5, 0.6],
        ]
        const blended = await bond_band_colors(page, initial, bands)
        const [left, right] = blended
        // The projected orientation can mirror left/right, but a constant mid-mix makes them match.
        expect(channel_diff(left, right), JSON.stringify({ left, right })).toBeGreaterThan(25)
        const dimmer_endpoint_max = Math.min(Math.max(...left), Math.max(...right))
        // Gradient survives double conversion; endpoint max was 158 fixed versus 61 buggy.
        expect(dimmer_endpoint_max, JSON.stringify({ left, right })).toBeGreaterThan(80)

        // Split: each half takes its atom's color, which mix only along the edge between them
        const split_shot = await expect_canvas_changed_by(canvas, () =>
          set_scene_props(page, { bond_color_mode: `split` }),
        )
        const split = await bond_band_colors(page, split_shot, bands)
        // one half is flat (measured 2.3, blended 8.8) and the color steps at the middle, not
        // elsewhere (measured 46.8 across it, blended 20.9)
        const message = JSON.stringify({ blended, split })
        expect(channel_diff(split[2], split[3]), message).toBeLessThan(
          channel_diff(blended[2], blended[3]) / 2,
        )
        expect(channel_diff(split[3], split[4]), message).toBeGreaterThan(
          1.5 * channel_diff(blended[3], blended[4]),
        )
        // Custom color: both ends take bond_color
        const custom_shot = await expect_canvas_changed_by(canvas, () =>
          set_scene_props(page, { bond_color_mode: `custom`, bond_color: `#ff0000` }),
        )
        const custom = await bond_band_colors(page, custom_shot, bands)
        for (const [red, green, blue] of custom)
          expect(red - Math.max(green, blue), JSON.stringify(custom)).toBeGreaterThan(85)
        // By length: the whole bond takes the color scale's color at its length (2.4 A), here
        // viridis' yellow and dark purple ends. By order: a single bond's blue. Each compares
        // its two strongest channels with its weakest (measured 55, 67 and 60).
        const viridis = (value_range: [number, number]) => ({
          bond_color_mode: `length`,
          bond_color_scale: { scheme: `interpolateViridis`, value_range },
        })
        for (const [props, [bright_1, bright_2, dark], min_diff] of [
          [viridis([0, 2.4]), [0, 1, 2], 35],
          [viridis([2.4, 5]), [0, 2, 1], 40],
          [{ bond_color_mode: `order` }, [2, 2, 0], 35],
        ] as const) {
          const shot = await expect_canvas_changed_by(canvas, () =>
            set_scene_props(page, props),
          )
          for (const color of await bond_band_colors(page, shot, bands))
            expect(
              Math.min(color[bright_1], color[bright_2]) - color[dark],
              JSON.stringify({ props, color }),
            ).toBeGreaterThan(min_diff)
        }
        // back to gradient: the atoms' colors return (both have one, so bond_color is unused)
        await set_scene_props(page, { bond_color_mode: `gradient` })
        // by color, not bytes: the clip also holds the overlays and translucent well, which
        // differed by a few levels on CI with no visible change
        await expect
          .poll(async () => {
            const restored = await bond_band_colors(
              page,
              await canvas_screenshot(canvas),
              bands,
            )
            return Math.max(...restored.map((color, idx) => channel_diff(color, blended[idx])))
          })
          .toBeLessThanOrEqual(3)

        // One orbit + zoom: bonds must stay rendered after camera motion.
        await drag_canvas(canvas, { dx: 100 })
        await expect_canvas_changed(canvas, initial)
        const after_camera = await expect_canvas_changed_by(canvas, async () => {
          const { x: coord_x, y: coord_y } = await canvas_center(canvas)
          await page.mouse.move(coord_x, coord_y)
          await zoom_wheel(page, -200)
        })
        expect(await count_canvas_content_pixels(page, after_camera)).toBeGreaterThan(100)
      },
    )

    test(`edit-bonds context menu sets explicit bond order`, async ({ page }) => {
      await dispatch_two_atom_bond_structure(page, 1)
      await page.getByTestId(`btn-set-edit-bonds`).click()

      await click_canvas_center(page, `right`)
      const menu = bond_menu(page)
      await expect(menu).toBeVisible()
      await expect(menu).toContainText(`Bond Order`)
      await menu.getByRole(`button`, { name: `Double` }).click()

      await expect(menu).toBeHidden()
      await click_canvas_center(page, `right`)
      await expect(menu).toBeVisible()
      await expect(menu).toContainText(`Bond Order (2)`)
      await expect_bonds(page, bond_0_1(2))
      await reset_bond_edits(page)
      await expect_bonds(page, bond_0_1(1))

      // Delete mode must still allow right-click order edits (not only left-click delete).
      await page.getByTestId(`btn-set-bond-delete`).click()
      await click_canvas_center(page, `right`)
      await expect(menu).toBeVisible()
      await menu.getByRole(`button`, { name: `Triple` }).click()
      await expect_bonds(page, bond_0_1(3))
    })

    test(`edit-bonds add mode opens order editing after clicking two atoms`, async ({
      page,
    }) => {
      await dispatch_two_atom_bond_structure(page, 1)
      await set_scene_props(page, labelled)
      await page.getByTestId(`btn-set-edit-bonds`).click()
      await expect(page.getByTestId(`bond-edit-mode-status`)).toContainText(`add`)

      await click_canvas_center(page)
      const menu = bond_menu(page)
      await expect(menu).toBeHidden()
      await expect_bonds(page, undefined)
      await page.getByTestId(`btn-clear-selected`).click()
      await page.getByTestId(`btn-clear-measured`).click()

      await select_atom_label_with_keyboard(page, `C`)
      await expect(menu).toBeHidden()
      await select_atom_label_with_keyboard(page, `O`)
      await expect(menu).toBeVisible()
      await menu.getByRole(`button`, { name: `Close` }).click()
    })

    test(`edit-bonds add mode creates selected-order bond between unbonded atoms`, async ({
      page,
    }) => {
      await dispatch_two_atom_unbonded_structure(page)
      await page.getByTestId(`btn-set-edit-bonds`).click()
      const order_select = bond_order_select(page)
      await order_select.selectOption({ label: `Double` })

      await select_atom_label_with_keyboard(page, `C`)
      await select_atom_label_with_keyboard(page, `O`)
      await expect_bonds(page, bond_0_1(2))

      await order_select.selectOption({ label: `Triple` })
      await undo_bond_edit(page)
      await expect(order_select).toHaveValue(`2`)
      await expect_bonds(page, undefined)

      await select_atom_label_with_keyboard(page, `C`)
      await select_atom_label_with_keyboard(page, `O`)
      await expect_bonds(page, bond_0_1(2))
    })

    test(`edit-bonds add mode handles image atom bonds`, async ({ page }) => {
      await dispatch_two_image_atom_unbonded_structure(page)
      await page.getByTestId(`btn-set-edit-bonds`).click()

      const menu = bond_menu(page)
      await select_atom_label_with_keyboard(page, `C`, `first`)
      await expect(menu).toBeHidden()
      await select_atom_label_with_keyboard(page, `O`)

      await expect(menu).toBeHidden()
      // a bond to an image atom is stored as its base site plus the image's lattice shift
      await expect_bonds(page, [
        { site_idx_1: 0, site_idx_2: 1, cell_shift: [1, 0, 0], order: 1 },
      ])

      await reset_bond_edits(page)
      await expect_bonds(page, undefined)

      await select_atom_label_with_keyboard(page, `C`, `first`)
      await select_atom_label_with_keyboard(page, `C`)
      await expect_bonds(page, [
        { site_idx_1: 0, site_idx_2: 0, cell_shift: [1, 0, 0], order: 1 },
      ])

      await dispatch_periodic_image_structure(page, {
        bonding_options: {},
        show_site_labels: true,
      })
      await expect_bonds(page, undefined)

      await select_atom_label_with_keyboard(page, `C`, `first`)
      await expect(menu).toBeHidden()
      await select_atom_label_with_keyboard(page, `O`)

      await expect(menu).toBeVisible()
      await expect_bonds(page, undefined)
    })

    test(`edit-bonds shortcuts switch modes and keyboard undo redo`, async ({ page }) => {
      await dispatch_two_atom_bond_structure(page, 1)
      await page.getByTestId(`btn-set-edit-bonds`).click()
      const structure_div = page.locator(`#test-structure`)
      const mode_status = page.getByTestId(`bond-edit-mode-status`)
      await structure_div.getByRole(`button`, { name: `Add` }).focus()
      await page.keyboard.press(`d`)
      await expect(mode_status).toContainText(`delete`)
      for (const init of [
        { key: `z`, [primary_modifier]: true },
        { key: `y`, [primary_modifier]: true },
        { key: `z`, [primary_modifier]: true, shiftKey: true },
      ]) {
        await expect(dispatch_cancelable_keydown(structure_div, init)).resolves.toBe(true)
      }
      await page.keyboard.press(`a`)
      await expect(mode_status).toContainText(`add`)
      // typing into the order select must not trigger the mode shortcut
      const order_select = bond_order_select(page)
      await order_select.focus()
      await page.keyboard.press(`d`)
      await expect(mode_status).toContainText(`add`)
      await expect(order_select).toBeEnabled()
      await structure_div.getByRole(`button`, { name: `Add` }).focus()
      await page.keyboard.press(`d`)

      await click_canvas_center(page)
      await expect_bonds(page, [])

      await page.keyboard.press(`${primary_modifier_key}+Z`)
      await expect_bonds(page, bond_0_1(1))

      await page.keyboard.press(`${primary_modifier_key}+Y`)
      await expect_bonds(page, [])
    })

    test(
      `edit-bonds delete mode removes auto-detected and manual bonds to image atoms`,
      { tag: `@webgl` },
      async ({ page }) => {
        const canvas = structure_canvas(page)

        // auto-detected image bond: hovering highlights it, clicking deletes it
        await dispatch_periodic_image_structure(page, {
          bonding_options: {},
        })
        await page.getByTestId(`btn-set-edit-bonds`).click()
        await page.getByTestId(`btn-set-bond-delete`).click()
        await expect_canvas_changed_by(canvas, async () => {
          const outer_delete_area = await canvas_center(canvas, { y: 24 })
          await page.mouse.move(outer_delete_area.x, outer_delete_area.y)
        })
        await click_canvas_center(page)
        await expect_bonds(page, [])

        // manually added image bond
        await dispatch_periodic_image_structure(page, { ...unbonded, show_site_labels: true })
        await page.getByTestId(`btn-set-edit-bonds`).click()
        await page.getByTestId(`btn-set-bond-add`).click()
        await select_atom_label_with_keyboard(page, `C`, `first`)
        await select_atom_label_with_keyboard(page, `O`)
        await expect_bonds(page, [
          { site_idx_1: 0, site_idx_2: 1, cell_shift: [1, 0, 0], order: 1 },
        ])

        await page.getByTestId(`btn-set-bond-delete`).click()
        await click_canvas_center(page)
        await expect_bonds(page, undefined)
      },
    )

    test(`bond redo history is cleared after source changes and edit-atoms`, async ({
      page,
    }) => {
      await dispatch_two_atom_bond_structure(page, 1)
      const redo_button = page.getByRole(`button`, {
        name: `Redo bond edit (Cmd/Ctrl+Y or Cmd+Shift+Z)`,
      })
      const delete_center_bond = async () => {
        await page.getByTestId(`btn-set-bond-delete`).click()
        await click_canvas_center(page)
        await expect_bonds(page, [])
      }
      const undo_bond_delete = async (expected_bonds: unknown) => {
        await undo_bond_edit(page)
        await expect_bonds(page, expected_bonds)
      }
      const reenter_edit_bonds = async () => {
        await page.getByTestId(`btn-set-edit-atoms`).click()
        await page.getByTestId(`btn-set-edit-bonds`).click()
      }

      await page.getByTestId(`btn-set-edit-bonds`).click()

      // Mid-edit structure swap must emit the new structure's bonds (not keep the override).
      await click_canvas_center(page, `right`)
      const menu = bond_menu(page)
      await expect(menu).toBeVisible()
      await menu.getByRole(`button`, { name: `Double` }).click()
      await expect_bonds(page, bond_0_1(2))
      await dispatch_two_atom_bond_structure(page, 3)
      await expect(redo_button).toBeDisabled()
      await expect_bonds(page, bond_0_1(3))

      // external bonds prop write clears redo
      await delete_center_bond()
      await undo_bond_delete(bond_0_1(3))
      await set_structure_bonds(page, bond_0_1(2))
      await expect(redo_button).toBeDisabled()
      await expect_bonds(page, bond_0_1(2))

      // leaving for edit-atoms clears redo
      await delete_center_bond()
      await undo_bond_delete(bond_0_1(2))
      await reenter_edit_bonds()
      await expect(redo_button).toBeDisabled()

      // same for a structure whose bonds came from the bonds prop rather than the structure
      await dispatch_two_atom_unbonded_structure(page)
      await set_structure_bonds(page, bond_0_1(1))
      await page.getByTestId(`btn-set-edit-bonds`).click()
      await delete_center_bond()
      await undo_bond_delete(bond_0_1(1))
      await reenter_edit_bonds()
      await delete_center_bond()
      await undo_bond_delete(bond_0_1(1))
      await set_structure_bonds(page, undefined)
      await expect(redo_button).toBeDisabled()
    })

    // Bond order perception changes how many cylinders each bond renders (1/2/3 for
    // single/double/triple, 2 for aromatic), read straight from the instanced mesh.
    test(`bond order and aromatic display change instance counts @source`, async ({
      page,
    }) => {
      const bond_instances = async () => (await rendered_instance_counts(page)).bonds

      // CO2: two auto-detected C-O bonds render single (2 cylinders) until perception
      // relabels both as double (4 cylinders)
      await dispatch_co2(page)
      await expect.poll(bond_instances).toBe(2)
      await set_scene_props(page, { auto_bond_order: true })
      await expect.poll(bond_instances).toBe(4)

      // Planar benzene ring (6 C in a hexagon, 1.39 Å radius), no explicit bonds ->
      // connectivity ring detected, perception flags it aromatic: 6 × 2 cylinders. Kekulé
      // alternates 3 single + 3 double = 9 cylinders.
      const ring = Array.from({ length: 6 }, (_, idx) => {
        const angle = (idx * Math.PI) / 3
        return make_site(
          `C`,
          [Math.cos(angle) * 1.39, Math.sin(angle) * 1.39, 0],
          [0, 0, 0],
          `C${idx + 1}`,
        )
      })
      await dispatch_structure(
        page,
        { sites: ring },
        {
          ...front_camera,
          show_bonds: `always`,
          auto_bond_order: true,
          aromatic_display: `aromatic`,
        },
      )
      await expect.poll(bond_instances).toBe(12)
      await set_scene_props(page, { aromatic_display: `kekule` })
      await expect.poll(bond_instances).toBe(9)
    })

    test(
      `manual override wins over perceived bond order`,
      { tag: `@webgl` },
      async ({ page }) => {
        await dispatch_co2(page)
        await expect_bonds(page, undefined)
        // Re-assert the camera: setting a structure re-frames it on the new cell and drops the
        // camera_target sent alongside, which would slide the bond off the canvas centre.
        await set_scene_props(page, { auto_bond_order: true, ...front_camera })

        await page.getByTestId(`btn-set-edit-bonds`).click()

        // dispatch_co2 puts the C-O1 bond midpoint at the canvas centre, but the click only
        // picks it once perception has rebuilt the bond meshes and the camera has settled
        // there, and neither has an event to wait on. Retry the click until it lands.
        const menu = bond_menu(page)
        await expect(async () => {
          await click_canvas_center(page, `right`)
          await expect(menu).toBeVisible({ timeout: 500 })
        }).toPass({ timeout: 15_000 })
        // the menu first reports the perceived double, so perception is driving the order
        await expect(menu).toContainText(`Bond Order (2)`)
        await menu.getByRole(`button`, { name: `Triple` }).click()
        await expect(menu).toBeHidden()
        await expect
          .poll(() => get_structure_bonds(page))
          .toContainEqual(expect.objectContaining({ order: 3 }))

        await page.getByTestId(`btn-set-bond-delete`).click()
        await click_canvas_center(page)
        await expect_bonds(page, [])
        await reset_bond_edits(page)
        await expect_bonds(page, undefined)
      },
    )

    test(`site labels avoid adjacent bond directions`, { tag: `@webgl` }, async ({ page }) => {
      await dispatch_structure(
        page,
        {
          sites: [
            make_site(`C`, [-2.4, 0, 0]),
            make_site(`C`, [-1.2, 0, 0], undefined, `C2`),
            make_site(`O`, [0, 0, 0]),
            make_site(`N`, [1.2, 0, 0]),
            make_site(`C`, [-1.2, 1.25, 0], undefined, `C3`),
          ],
          properties: {
            bonds: [
              { site_idx_1: 0, site_idx_2: 1, order: 1 },
              { site_idx_1: 1, site_idx_2: 2, order: 2 },
              { site_idx_1: 2, site_idx_2: 3, order: 3 },
              { site_idx_1: 1, site_idx_2: 4, order: `aromatic` },
            ],
          },
        },
        {
          camera_position: [0, 0, 12],
          show_site_labels: true,
          show_site_indices: true,
          ...unbonded,
        },
      )

      const label = (text: string) =>
        page.locator(`#test-structure .atom-label`).filter({ hasText: text })
      const label_center = async (text: string) => {
        const box = await require_bbox(label(text), `${text} label`)
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      }
      // midline between C-1 and O-3, and C-2's vertical gap from it, vs their horizontal span
      const label_geometry = async () => {
        const [value_c_1, value_c_2, oxygen_3] = await Promise.all(
          [`C-1`, `C-2`, `O-3`].map(label_center),
        )
        return {
          vertical_gap: value_c_2.y - (value_c_1.y + oxygen_3.y) / 2,
          horizontal_span: oxygen_3.x - value_c_1.x,
        }
      }
      await expect(label(`C-1`)).toBeVisible()
      await expect(label(`C-2`)).toBeVisible()
      const before = await label_geometry()
      expect(before.vertical_gap).toBeGreaterThan(10)

      const canvas = structure_canvas(page)
      const canvas_rect = await canvas_box(canvas)
      // force: a site label sits over the centre and is pointer-events: auto, so Playwright
      // refuses the hover as intercepted. Only the cursor position matters here — the wheel
      // events below reach the camera controls through the label either way.
      await canvas.hover({
        force: true,
        position: { x: canvas_rect.width / 2, y: canvas_rect.height / 2 },
      })
      // Zoom in strongly enough that world-space label offsets would balloon;
      // this keeps the regression sensitive to screen-space placement.
      for (let wheel_idx = 0; wheel_idx < 8; wheel_idx++) {
        await zoom_wheel(page, -700)
      }
      await expect
        .poll(async () => (await label_geometry()).horizontal_span)
        .toBeGreaterThan(before.horizontal_span * 2)

      const after = await label_geometry()
      expect(after.vertical_gap / before.vertical_gap).toBeLessThan(
        after.horizontal_span / before.horizontal_span,
      )
    })
  })
})

// Invalid pair cutoffs (min > max) reach every bond search of a real scene (bonds, boundary
// image completion, whole molecules): the viewer keeps rendering with one notice and no
// errors, and the cutoff row in the controls fixes the range, which clears the notice
test_without_errors(
  `invalid pair cutoffs keep the rendered viewer and its controls usable`,
  { tag: `@webgl` },
  async ({ page }) => {
    const canvas = await goto_structure_test(page)
    await set_scene_props(page, {
      show_bonds: `always`,
      bonding_strategy: `pair_cutoffs`,
      bonding_options: { pair_cutoffs: { pair_cutoffs: { 'Cs-Cs': [6, 5] } } },
    })
    const pane = await open_settings_pane(page)
    await pane.locator(`[data-key="keep_molecules_whole"] input[type="checkbox"]`).check()
    await pane.locator(`[data-key="image_atom_completion"] select`).selectOption(`boundary`)
    const notice = page.locator(`#test-structure .viewer-toast`)
    await expect(notice).toContainText(
      `Invalid pair_cutoffs bonding option pair_cutoffs: 'Cs-Cs' must be [min, max]`,
    )
    await expect(canvas).toBeVisible()
    const max_input = pane.locator(`input[aria-label="Cs-Cs max (Å)"]`)
    await max_input.fill(`7`)
    await max_input.press(`Enter`)
    await expect(notice).not.toContainText(`Invalid pair_cutoffs`)
    await expect(canvas).toBeVisible()
  },
)
