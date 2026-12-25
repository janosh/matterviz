import { MAGNETIC_ORDERING_CATEGORY } from '#lib/convex-hull/types.ts'
import { expect, type Locator, type Page } from '@playwright/test'
import { EXPECT_TIMEOUT, goto_hydrated, wait_for_frames } from '../helpers.ts'

// The performance page builds synthetic entries client-side (no fixture download), so it is
// the fast route to a hull of a given size; resolves to the rendered diagram
export const goto_perf_page = async (
  page: Page,
  dim: `2d` | `3d` | `4d`,
  query: string,
): Promise<Locator> => {
  await goto_hydrated(page, `/test/convex-hull-performance?dim=${dim}&${query}`)
  return page.locator(`.convex-hull-${dim}`).first()
}

// Open a DraggablePane through its toggle, re-clicking while a click lands before hydration.
// Clicks only while the toggle reports the pane closed, so a retry never closes it again.
async function open_pane(
  diagram: Locator,
  pane_selector: string,
  toggle_selector: string,
): Promise<Locator> {
  const pane = diagram.locator(`.draggable-pane.${pane_selector}`)
  const toggle = diagram.locator(toggle_selector).first()
  await expect(async () => {
    if ((await toggle.getAttribute(`aria-expanded`)) !== `true`) await dom_click(toggle)
    expect(await toggle.getAttribute(`aria-expanded`)).toBe(`true`)
  }).toPass({ timeout: EXPECT_TIMEOUT })
  await expect(pane).toBeVisible()
  return pane
}

export const open_controls_pane = (diagram: Locator): Promise<Locator> =>
  open_pane(
    diagram,
    `convex-hull-controls-pane`,
    `.legend-controls-btn, .convex-hull-controls-toggle`,
  )

// Open the controls and return their ferromagnetic filter. One toggle per ordering present in
// the data; swatch rendering is covered by ConvexHullControls vitest.
export const open_fm_toggle = async (diagram: Locator): Promise<Locator> => {
  const controls = await open_controls_pane(diagram)
  await expect(controls.getByText(`Magnetic`, { exact: true })).toBeVisible()
  const toggles = controls.locator(`.category-filters .legend-item`)
  await expect(toggles).toHaveCount(Object.keys(MAGNETIC_ORDERING_CATEGORY.markers).length)
  return toggles.filter({ hasText: /\bFM \(/ }).first()
}

// Fill the number inputs beside the given labels
export const fill_number_inputs = async (
  controls: Locator,
  values: Record<string, string>,
): Promise<void> => {
  for (const [label, value] of Object.entries(values)) {
    const row = controls.getByText(label).locator(`..`)
    await row.locator(`input[type="number"]`).first().fill(value)
  }
}

export const open_info_pane = (diagram: Locator): Promise<Locator> =>
  open_pane(diagram, `convex-hull-info-pane`, `.info-btn`)

// Resolve after two animation frames: a pointer move threlte coalesces dispatches in the
// first, and Svelte's DOM flush (and any rAF-scheduled canvas draw) lands before the second
export const after_frames = (page: Page): Promise<void> => wait_for_frames(page, 2)

// Visible count X of an info-pane "Visible ... X / Y" row
export const visible_count = async (info: Locator, testid: string): Promise<number> => {
  const text = await info.getByTestId(testid).textContent()
  const match = text?.match(/(?<visible>\d+)\s*\//)
  if (!match?.groups) throw new Error(`unparsable ${testid} text: ${text}`)
  return Number(match.groups.visible)
}

// Position-sensitive rolling hash over every 4th canvas pixel, so small marker changes register
export const get_canvas_hash = (canvas: Locator): Promise<string> =>
  canvas.evaluate((element) => {
    const ctx = (element as HTMLCanvasElement).getContext(`2d`)
    if (!ctx) return ``
    const { data } = ctx.getImageData(0, 0, element.clientWidth, element.clientHeight)
    let hash = 0
    // Math.imul wraps to 32 bits, keeping the rolling hash in safe-integer range
    for (let idx = 0; idx < data.length; idx += 16) {
      hash = Math.imul(hash, 31) + data[idx]
    }
    return hash.toString()
  })

// Dispatch directly through Playwright so canvas overlays cannot intercept control clicks.
export const dom_click = (target: Locator): Promise<void> => target.dispatchEvent(`click`)

// The hull-face color mode buttons all render, `active` is selected and the uniform color
// picker shows only in Uniform mode; resolves to the button group
export const expect_face_color_modes = async (
  controls: Locator,
  active: `Uniform` | `Formation energy` | `Element` | `Index`,
): Promise<Locator> => {
  const mode_buttons = controls.locator(`.face-color-mode-buttons`)
  await expect(mode_buttons).toBeVisible()
  for (const label of [`Uniform`, `Formation energy`, `Element`, `Index`]) {
    await expect(mode_buttons.getByText(label)).toBeVisible()
  }
  await expect(mode_buttons.getByText(active)).toHaveClass(/active/)
  const color_picker = controls.locator(`input[type="color"]`).first()
  await expect(color_picker).toBeVisible({ visible: active === `Uniform` })
  return mode_buttons
}
