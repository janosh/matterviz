// One export path for every kind of figure: each viewer's export pane saves what is on screen
// as a PNG and an SVG
import { expect, type Page, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { webgl_on_ci_for_tagged } from './helpers.ts'

webgl_on_ci_for_tagged()

// What a saved image shows: its pixel size, its top left pixel (RGBA), how many distinct
// colors a sparse sample of it holds (a blank or failed render holds one) and the share of
// that sample that is opaque, decoded by the page
const inspect_image = (page: Page, file: Buffer, type = `image/png`) =>
  page.evaluate(
    async ([encoded, mime]) => {
      const bytes = Uint8Array.from(atob(encoded), (char) => char.codePointAt(0) ?? 0)
      const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }))
      const { width, height } = bitmap
      const canvas = Object.assign(document.createElement(`canvas`), { width, height })
      const ctx = canvas.getContext(`2d`)
      if (!ctx) throw new Error(`no 2d context`)
      ctx.drawImage(bitmap, 0, 0)
      const { data } = ctx.getImageData(0, 0, width, height)
      const colors = new Set<number>()
      const stride = 4 * Math.max(1, Math.floor(data.length / 4 / 20_000))
      let [n_sampled, n_opaque] = [0, 0]
      for (let pos = 0; pos < data.length; pos += stride) {
        colors.add(new DataView(data.buffer).getUint32(pos))
        n_sampled += 1
        if (data[pos + 3] === 255) n_opaque += 1
      }
      return {
        width,
        height,
        n_colors: colors.size,
        opaque: n_opaque / n_sampled,
        corner: [...data.subarray(0, 4)],
      }
    },
    [file.toString(`base64`), type],
  )

const inspect_svg = (page: Page, markup: string) =>
  page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, `image/svg+xml`)
    const count = (selector: string) => doc.querySelectorAll(selector).length
    return {
      root: doc.documentElement.localName,
      view_box: doc.documentElement.getAttribute(`viewBox`)?.split(` `).map(Number),
      // controls and HTML never reach a figure: an SVG holding either fails to rasterize
      foreign: count(`parsererror, foreignObject, button, input, select`),
      images: count(`image[href^="data:image/"]`),
      // the first embedded image (a GPU scene), as base64 PNG
      scene: doc
        .querySelector(`image[href^="data:image/png;base64,"]`)
        ?.getAttribute(`href`)
        ?.split(`,`)[1],
      // the positioned groups (ticks, markers) of charts nested in an HTML figure
      chart_groups: count(`svg svg g[transform]`),
      drawn: count(`path, rect, circle, line, text, image`),
      text: doc.documentElement.textContent,
    }
  }, markup)

// Open a figure's export pane and return a function saving one of its formats. Header
// buttons reveal on hover and sit under whatever the pointer last touched, so the click is
// dispatched, and again if it came before hydration attached the handler.
async function open_export_pane(page: Page, toggle: string) {
  const button = page.locator(toggle).first()
  // Demos mount as they near the viewport, so until the figure's own is in, bring the first
  // unmounted one into view. Scrolling down blindly can pass a demo before hydration lets it
  // notice, and it then stays unmounted above the viewport.
  const unmounted = page.locator(`.lazy-mount > .placeholder`).first()
  await expect(async () => {
    if (!(await button.count())) {
      if (await unmounted.count()) await unmounted.scrollIntoViewIfNeeded()
      else await page.evaluate(() => window.scrollBy(0, 800))
    }
    await expect(button).toBeAttached({ timeout: 500 })
  }).toPass()
  await button.scrollIntoViewIfNeeded()
  const pane = page.locator(`.export-pane`)
  const item = (format: string) =>
    pane.getByRole(`button`, { name: `Download ${format}`, exact: true })
  await expect(async () => {
    if (!(await item(`PNG`).isVisible())) await button.dispatchEvent(`click`)
    await expect(item(`PNG`)).toBeVisible({ timeout: 1000 })
  }).toPass()
  return async (format: string) => {
    const downloaded = page.waitForEvent(`download`)
    await item(format).click()
    const download = await downloaded
    expect(download.suggestedFilename()).toMatch(new RegExp(`\\.${format.toLowerCase()}$`))
    const path = await download.path()
    if (!path) throw new Error(`No ${format} downloaded`)
    return readFile(path)
  }
}

for (const [name, route, toggle, tag, n_images, n_chart_groups] of [
  [`an SVG chart`, `/plot/histogram`, `.histogram .export-toggle`, [], 0, 0],
  [
    `a chart with fixed bins`,
    `/plot/spacegroup-bar-plot`,
    `.bar-plot .export-toggle`,
    [],
    0,
    0,
  ],
  // figures whose only chrome is the export button, showing the element it sits in
  [`a free energy plot`, `/phase-diagram`, `.gibbs-energy-plot .export-toggle`, [], 0, 0],
  [
    `a phase ladder`,
    `/phase-diagram/pressure-temperature`,
    `.phase-ladder .export-toggle`,
    [],
    0,
    0,
  ],
  [
    `a grid of facets`,
    `/plot/facet-grid`,
    `.facet-grid > .header-controls .export-toggle`,
    [],
    0,
    8,
  ],
  [`an HTML grid`, `/periodic-table`, `.periodic-table .export-toggle`, [], 0, 0],
  [`an HTML table`, `/test/toggle-menu`, `.table-container .export-toggle`, [], 0, 0],
  [
    `a panel of charts`,
    `/spectral/bands-and-dos`,
    `.bands-and-dos .export-toggle[aria-label="Export all panels"]`,
    [],
    0,
    8,
  ],
  // the viewer the demo page captions: the caption sits inside it but is not its figure
  [
    `a 3D viewer`,
    `/structure`,
    `.structure:has(.demo-overlay-label) .export-toggle`,
    [`@webgl`],
    1,
    0,
  ],
  // nested under a parent that re-spreads its props, which once unset the viewer's figure
  [
    `a nested 3D viewer`,
    `/spectral/phonon-mode-explorer?file=NaCl-Gamma-X-band.yaml`,
    `.phonon-mode-explorer .structure .export-toggle`,
    [`@webgl`],
    1,
    0,
  ],
] as const) {
  test(`${name} exports as PNG and SVG`, { tag: [...tag] }, async ({ page }) => {
    await page.goto(route, { waitUntil: `load` })
    const save = await open_export_pane(page, toggle)

    const png = await inspect_image(page, await save(`PNG`))
    expect(Math.min(png.width, png.height), `PNG size`).toBeGreaterThan(100)
    expect(png.n_colors, `PNG colors`).toBeGreaterThan(8)

    const svg = await inspect_svg(page, (await save(`SVG`)).toString(`utf8`))
    expect(svg).toMatchObject({ root: `svg`, foreign: 0 })
    // the viewer's own buttons and panes are not part of its figure
    expect(svg.text).not.toMatch(
      /export|download|fullscreen|file name|save to|dpi|background/i,
    )
    // nor is the caption a demo page lays over it
    for (const caption of await page.locator(`.demo-overlay-label`).allTextContents())
      if (caption.trim()) expect(svg.text).not.toContain(caption.trim())
    // at the least a viewer's scene under its legend's one element (a box and two texts)
    expect(svg.drawn, `SVG marks`).toBeGreaterThan(3)
    // a GPU scene embeds as an image under its vector labels
    expect(svg.images).toBeGreaterThanOrEqual(n_images)
    if (n_images) {
      // and that image shows the scene: shaded atoms on a clear canvas, where a render that
      // never ran (its text labels drawn all the same) leaves one color and nothing opaque
      const scene = await inspect_image(page, Buffer.from(svg.scene ?? ``, `base64`))
      expect(scene.n_colors, `scene colors`).toBeGreaterThan(32)
      expect(scene.opaque, `opaque share of the scene`).toBeGreaterThan(0.02)
    }
    // charts inside a figure keep their structure: ticks and markers stay where they are
    expect(svg.chart_groups).toBeGreaterThanOrEqual(n_chart_groups)
    // both files show the same figure: the PNG is the SVG at 2 px per unit (144 DPI)
    const [, , width, height] = svg.view_box ?? []
    expect([png.width, png.height]).toEqual([Math.round(2 * width), Math.round(2 * height)])
  })
}

// Figures are saved see-through, ready for any page; the pane's Background option paints the
// color the figure is seen on, which a JPEG (no alpha channel) always gets
test(`images are transparent unless the pane's Background option is checked`, async ({
  page,
}) => {
  await page.goto(`/plot/histogram`, { waitUntil: `load` })
  const figure = page.locator(`.histogram`).first()
  await figure.scrollIntoViewIfNeeded()
  const save = await open_export_pane(page, `.histogram .export-toggle`)
  const corner = async (format: string) =>
    (await inspect_image(page, await save(format), `image/${format.toLowerCase()}`)).corner
  expect((await corner(`PNG`))[3], `PNG alpha`).toBe(0)
  const jpeg = await corner(`JPEG`)
  await page.locator(`.export-pane`).getByLabel(`Background`).check()
  const png = await corner(`PNG`)
  expect(png[3], `PNG alpha with Background`).toBe(255)
  // the color on screen just inside the figure's corner, within JPEG's lossy encoding
  const box = await figure.boundingBox()
  if (!box) throw new Error(`figure not laid out`)
  const clip = { x: box.x + 6, y: box.y + 6, width: 2, height: 2 }
  const seen = (await inspect_image(page, await page.screenshot({ clip }))).corner
  for (const [name, image] of [
    [`PNG`, png],
    [`JPEG`, jpeg],
  ] as const)
    for (const [idx, channel] of seen.slice(0, 3).entries())
      expect(Math.abs(image[idx] - channel), `${name} channel ${idx}`).toBeLessThanOrEqual(3)
})
