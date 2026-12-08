import { expect, type Locator, type Page, test } from '@playwright/test'
import {
  goto_structure_test,
  open_structure_control_pane,
  set_structure,
  structure_canvas,
  expect_canvas_changed_by,
  webgl_on_ci_for_tagged,
} from '../helpers.ts'

webgl_on_ci_for_tagged()

const SITE_PROPS = {
  multi: [
    {
      force_DFT: [0.1, -0.2, 0.15],
      force_MLFF: [0.12, -0.18, 0.14],
      magmom: [0, 0, 2.5],
    },
    {
      force_DFT: [0.2, -0.4, 0.3],
      force_MLFF: [0.24, -0.36, 0.28],
      magmom: [0, 0, -2.5],
    },
  ],
  single: [{ force: [0.3, -0.1, 0.2] }, { force: [0.6, -0.2, 0.4] }],
} as const

// Inject a test structure with vector site properties; the component auto-populates one
// vector layer per key (union over all sites) and surfaces them in its pane
const inject_vectors = (page: Page, mode: `multi` | `single`) =>
  set_structure(page, {
    charge: 0,
    lattice: {
      matrix: [
        [3.128, 0, 0],
        [0, 3.128, 0],
        [0, 0, 3.128],
      ],
      pbc: [true, true, true],
      a: 3.128,
      b: 3.128,
      c: 3.128,
      alpha: 90,
      beta: 90,
      gamma: 90,
      volume: 30.62,
    },
    sites: SITE_PROPS[mode].map((props, idx) => ({
      species: [{ element: `Cs`, occu: 1 }],
      abc: [idx * 0.5, idx * 0.5, idx * 0.5],
      xyz: [idx * 1.564, idx * 1.564, idx * 1.564],
      label: `Cs`,
      properties: props,
    })),
  })

// rows carry their setting key; per-layer scale sliders are keyed `vector_scale:<key>`
const row = (pane: Locator, key: string) => pane.locator(`[data-key="${key}"]`)

test.describe(`Site Vectors`, { tag: `@webgl` }, () => {
  test(`single- and multi-vector structures get matching layer controls`, async ({ page }) => {
    await goto_structure_test(page)
    const canvas = structure_canvas(page)

    await test.step(`single vector key: arrows, no origin gap or per-key scale`, async () => {
      await expect_canvas_changed_by(canvas, () => inject_vectors(page, `single`))

      const { pane_div } = await open_structure_control_pane(page)
      await expect(pane_div.getByRole(`region`, { name: /site vectors/i })).toBeVisible()
      await expect(row(pane_div, `vector_config:force`)).toBeVisible()
      await expect(row(pane_div, `vector_scale`)).toBeVisible()
      await expect(row(pane_div, `vector_scale_mode`)).toBeVisible()
      await expect(row(pane_div, `vector_origin_gap`)).toHaveCount(0)
      await expect(pane_div.locator(`[data-key^="vector_scale:"]`)).toHaveCount(0)

      const scale_mode = row(pane_div, `vector_scale_mode`).locator(`select`)
      await expect(scale_mode).toHaveValue(`auto`)
      await expect_canvas_changed_by(canvas, () => scale_mode.selectOption(`absolute`))
      await expect(scale_mode).toHaveValue(`absolute`)
    })

    await test.step(`multi vector keys: per-key layer toggles and scale sliders`, async () => {
      // the pane derives its vector rows from the structure, so the single-key rows go away
      await inject_vectors(page, `multi`)
      const { pane_div } = await open_structure_control_pane(page)
      await expect(row(pane_div, `vector_scale`)).toBeVisible()
      await expect(row(pane_div, `vector_origin_gap`)).toBeVisible()

      // only magmom draws by default (magmoms outrank forces); hidden layers show no scale
      for (const [key, shown] of [
        [`force_DFT`, false],
        [`force_MLFF`, false],
        [`magmom`, true],
      ] as const) {
        const toggle = row(pane_div, `vector_config:${key}`)
        await expect(toggle.locator(`input[type="checkbox"]`)).toBeChecked({ checked: shown })
        await expect(toggle.locator(`input[type="color"]`)).toBeVisible()
        await expect(row(pane_div, `vector_scale:${key}`)).toHaveCount(shown ? 1 : 0)
      }

      // Showing, recoloring and hiding a layer each repaint its arrows.
      const dft_toggle = row(pane_div, `vector_config:force_DFT`)
      await expect_canvas_changed_by(canvas, async () => {
        await dft_toggle.locator(`input[type="checkbox"]`).click()
        await expect(row(pane_div, `vector_scale:force_DFT`)).toBeVisible()
      })
      const magmom_toggle = row(pane_div, `vector_config:magmom`)
      await expect_canvas_changed_by(canvas, () =>
        magmom_toggle.locator(`input[type="color"]`).fill(`#00ff00`),
      )
      await expect_canvas_changed_by(canvas, async () => {
        await magmom_toggle.locator(`input[type="checkbox"]`).click()
        await expect(row(pane_div, `vector_scale:magmom`)).toHaveCount(0)
      })
    })
  })
})
