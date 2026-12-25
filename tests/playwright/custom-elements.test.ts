import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname } from 'node:path'
import { COMPONENTS, tag_name } from '../../src/elements/components.ts'
import { collect_console_errors, collect_page_errors, open_settings_pane } from './helpers.ts'

// The prebuilt custom-element bundle (src/elements) on a plain HTML page: no Svelte, no bundler.
// Served from a routed https origin (navigator.gpu needs a secure context) so worker and chunk
// URLs resolve as on any static host.
const origin = `https://elements.test`
const cif_path = `src/site/structures/LiFePO4.cif`
const h5_path = `src/site/trajectories/flame-gold-cluster-55-atoms.h5`
let dist_dir = ``
let requested: string[] = [] // pathnames the page fetched from the bundle origin

const page_html = (body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`

test.describe(`custom-element bundle`, () => {
  // build once for the whole file (not once per parallel worker), inside the hook's timeout
  test.describe.configure({ mode: `serial`, timeout: 120_000 })

  test.beforeAll(() => {
    dist_dir = mkdtempSync(`${tmpdir()}/matterviz-elements-`)
    const args = [`build`, `--config`, `src/elements/vite.config.ts`, `--outDir`, dist_dir]
    execFileSync(`pnpm`, [`exec`, `vp`, ...args], { stdio: `pipe` })
  })
  test.afterAll(() => rmSync(dist_dir, { recursive: true, force: true }))

  test.beforeEach(async ({ context }) => {
    requested = []
    // CORS headers as on a CDN, so pages on another origin can import the bundle
    const headers = { 'access-control-allow-origin': `*` }
    await context.route(`${origin}/**`, (route) => {
      const { pathname } = new URL(route.request().url())
      requested.push(pathname)
      if (pathname === `/structure.cif`) return route.fulfill({ path: cif_path, headers })
      if (pathname === `/trajectory.h5`) return route.fulfill({ path: h5_path, headers })
      if (extname(pathname) === `.js`) {
        return route.fulfill({ path: `${dist_dir}${pathname}`, headers })
      }
      return route.fulfill({ status: 404 })
    })
  })

  test(`mv-structure loads a source attribute, reads the structure back and leaves the page styles alone`, async ({
    page,
  }) => {
    const errors: string[] = []
    page.on(`pageerror`, (error) => errors.push(error.message))
    await page.emulateMedia({ colorScheme: `dark` })
    await page.route(`${origin}/`, (route) =>
      route.fulfill({
        contentType: `text/html`,
        body: page_html(`
          <style>html { --text-color: rgb(1, 2, 3) }</style>
          <table><tbody><tr><td>host</td></tr></tbody></table>
          <button>host</button>
          <section data-theme="light"></section>
          <mv-structure source="/structure.cif" show_controls="false" style="height: 400px"></mv-structure>
          <script>
            document.querySelector('mv-structure').on_file_load = (data) => {
              const { filename, structure } = data
              window.file_load = { is_event: data instanceof Event, filename, n_sites: structure.sites.length }
            }
          </script>
          <script type="module" src="/matterviz-elements.js"></script>`),
      }),
    )
    await page.goto(`${origin}/`)

    const element = page.locator(`mv-structure`)
    await expect(element.locator(`canvas`)).toBeVisible()
    // on_* callbacks get a plain object, not a DOM event
    await expect
      .poll(() => page.evaluate(() => Reflect.get(globalThis, `file_load`)))
      .toEqual({ is_event: false, filename: `structure.cif`, n_sites: 28 })
    // only the components the page uses are downloaded: of the registry's component chunks
    // (named after their file), the page fetched Structure's alone
    const component_names = new Set(
      Object.values(COMPONENTS).map((path) => path.split(`/`).at(-1)),
    )
    const fetched_components = requested
      .map((path) => /^\/assets\/(?<chunk>\w+)-/.exec(path)?.groups?.chunk)
      .filter((name) => component_names.has(name))
    expect([...new Set(fetched_components)]).toEqual([`Structure`])
    // the CIF parsed in the worker built without h5wasm (5 MB)
    // (parse-in-worker is the page's own code that starts it)
    const [parse_worker, ...others] = requested.filter((path) =>
      /\/(?!parse-in-)[\w-]+-worker-/.test(path),
    )
    expect(parse_worker).toMatch(/^\/assets\/parse-worker-/)
    expect(others).toEqual([])
    expect(statSync(`${dist_dir}${parse_worker}`).size).toBeLessThan(1e6)
    // `structure` is bindable: the component writes the parsed file back through the accessor,
    // as the plain object (structuredClone throws on a $state proxy, whose every read of a
    // 30k-site structure went through proxy traps)
    await expect
      .poll(() => element.evaluate((node) => Reflect.get(node, `structure`)?.sites?.length))
      .toBe(28)
    expect(
      await element.evaluate(
        (node) => structuredClone(Reflect.get(node, `structure`)).sites.length,
      ),
    ).toBe(28)
    // JSON attribute values arrive parsed, other strings verbatim, a removed attribute unsets
    expect(await element.evaluate((node) => Reflect.get(node, `show_controls`))).toBe(false)
    expect(await element.evaluate((node) => Reflect.get(node, `source`))).toBe(
      `/structure.cif`,
    )
    await element.evaluate((node) => node.removeAttribute(`show_controls`))
    expect(
      await element.evaluate((node) => Reflect.get(node, `show_controls`)),
    ).toBeUndefined()
    // a bare attribute is true
    await element.evaluate((node) => node.setAttribute(`show_controls`, ``))
    expect(await element.evaluate((node) => Reflect.get(node, `show_controls`))).toBe(true)
    // the element follows the (dark) page theme on itself, and hides like any element
    expect(await element.evaluate((node) => getComputedStyle(node).colorScheme)).toBe(`dark`)
    expect(await element.evaluate((node) => getComputedStyle(node).display)).toBe(`block`)
    // fills its parent's width, and a page rule beats the bundle's color tokens
    expect(
      await element.evaluate((node) => ({
        width: node.getBoundingClientRect().width,
        text_color: getComputedStyle(node).getPropertyValue(`--text-color`).trim(),
      })),
    ).toEqual({
      width: await page.evaluate(() => document.body.clientWidth),
      text_color: `rgb(1, 2, 3)`,
    })
    await element.evaluate((node) => node.toggleAttribute(`hidden`, true))
    expect(await element.evaluate((node) => getComputedStyle(node).display)).toBe(`none`)
    await element.evaluate((node) => node.toggleAttribute(`hidden`, false))

    // app.css stays off the host page (no demo-site shell, root color-scheme or bare-element
    // rules) while applying inside the elements (pointer cursor on their buttons)
    const host_and_inner_styles = () =>
      page.evaluate(() => {
        const style_of = (selector: string) =>
          getComputedStyle(document.querySelector(selector) as Element)
        return {
          body_padding: getComputedStyle(document.body).padding,
          root_scheme: getComputedStyle(document.documentElement).colorScheme,
          table_display: style_of(`table`).display,
          button_border: style_of(`body > button`).borderStyle,
          button_cursor: style_of(`body > button`).cursor,
          inner_button_cursor: style_of(`mv-structure button`).cursor,
        }
      })
    expect(await host_and_inner_styles()).toEqual({
      body_padding: `0px`,
      root_scheme: `normal`,
      table_display: `table`,
      button_border: `outset`,
      button_cursor: `default`,
      inner_button_cursor: `pointer`,
    })

    // a DOM move keeps the mounted component and its canvas past the deferred unmount, and
    // the theme follows the new ancestors (a light-themed section)
    const same_canvas_after_move = await element.evaluate(async (node) => {
      const canvas = node.querySelector(`canvas`)
      document.querySelector(`section`)?.append(node)
      await new Promise((resolve) => setTimeout(resolve, 0))
      return node.querySelector(`canvas`) === canvas
    })
    expect(same_canvas_after_move).toBe(true)
    await expect
      .poll(() => element.evaluate((node) => getComputedStyle(node).colorScheme))
      .toBe(`light`)
    // an inline color-scheme overrides the detected theme
    await element.evaluate((node) => (node.style.colorScheme = `dark`))
    expect(await element.evaluate((node) => getComputedStyle(node).colorScheme)).toBe(`dark`)

    // a real remount starts from the page's props: the old instance's parsed structure is gone
    // until the new one loads `source` again
    const structure_after_removal = await element.evaluate(async (node) => {
      const parent = node.parentElement
      node.remove()
      await new Promise((resolve) => setTimeout(resolve, 0))
      const left = Reflect.get(node, `structure`)
      parent?.append(node)
      return left
    })
    expect(structure_after_removal).toBeUndefined()
    await expect
      .poll(() => element.evaluate((node) => Reflect.get(node, `structure`)?.sites?.length))
      .toBe(28)
    expect(errors).toEqual([])
  })

  // set before mount (attribute) Svelte takes the bound-prop path, after mount (property) the
  // plain one: either way Structure's `a` shortcut mutates scene_props in place
  for (const when of [`before mount`, `after mount`] as const) {
    test(`a config object set ${when} re-renders when the component mutates it`, async ({
      page,
    }) => {
      const attr = when === `before mount` ? `scene_props='{"atom_radius": 0.5}'` : ``
      await page.route(`${origin}/`, (route) =>
        route.fulfill({
          contentType: `text/html`,
          body: page_html(`
            <mv-structure source="/structure.cif" ${attr} style="height: 400px"></mv-structure>
            <script type="module" src="/matterviz-elements.js"></script>`),
        }),
      )
      await page.goto(`${origin}/`)

      const element = page.locator(`mv-structure`)
      await expect(element.locator(`canvas`)).toBeVisible()
      if (when === `after mount`) {
        await element.evaluate((node) =>
          Reflect.set(node, `scene_props`, { atom_radius: 0.5 }),
        )
      }
      const pane = await open_settings_pane(page)
      const atoms = pane.getByRole(`checkbox`, { name: `Atoms`, exact: true })
      await expect(atoms).toBeChecked()
      await element.locator(`.structure`).focus()
      for (const checked of [false, true]) {
        await page.keyboard.press(`a`)
        await expect(atoms).toBeChecked({ checked })
      }
      expect(
        await element.evaluate((node) => {
          const { atom_radius, show_atoms } = Reflect.get(node, `scene_props`)
          return { atom_radius, show_atoms }
        }),
      ).toEqual({ atom_radius: 0.5, show_atoms: true })
    })
  }

  test(`props set before the bundle defines an element reach its component unproxied`, async ({
    page,
  }) => {
    const errors: string[] = []
    page.on(`pageerror`, (error) => errors.push(error.message))
    await page.route(`${origin}/`, (route) =>
      route.fulfill({
        contentType: `text/html`,
        body: page_html(`
          <mv-periodic-table></mv-periodic-table>
          <mv-box-plot series='[{"label": "alpha", "y": [1, 2, 3, 4, 9]}]' style="height: 300px"></mv-box-plot>
          <script>
            // a framework assigning props before the custom element is defined
            window.heatmap = { H: 1, He: 2, Fe: 3 }
            document.querySelector('mv-periodic-table').heatmap_values = window.heatmap
          </script>
          <script type="module" src="/matterviz-elements.js"></script>
          <script type="module" src="/matterviz-elements.js?again"></script>`),
      }),
    )
    await page.goto(`${origin}/`)

    const table = page.locator(`mv-periodic-table`)
    // 118 elements plus the lanthanide and actinide placeholders
    await expect(table.locator(`.element-tile`)).toHaveCount(120)
    await expect(table.locator(`div.colorbar`)).toBeVisible()
    expect(
      await table.evaluate((node) => ({
        own: Object.hasOwn(node, `heatmap_values`),
        same: Reflect.get(node, `heatmap_values`) === Reflect.get(globalThis, `heatmap`),
      })),
    ).toEqual({ own: false, same: true })
    // later assignments re-render: dropping the heatmap removes its color bar
    await table.evaluate((node) => Reflect.set(node, `heatmap_values`, undefined))
    await expect(table.locator(`div.colorbar`)).toHaveCount(0)

    // every component of the registry shared with the anywidget is an element, and one
    // without a dedicated test above renders the data of its JSON attribute
    const tags = Object.values(COMPONENTS).map(tag_name)
    expect(tags).toContain(`mv-phonon-mode-explorer`)
    expect(
      await page.evaluate((names) => names.filter((tag) => !customElements.get(tag)), tags),
    ).toEqual([])
    await expect(page.locator(`mv-box-plot`).getByText(`alpha`).first()).toBeVisible()

    // props that share a name with HTMLElement members (a plot's title) are the component's
    expect(
      await page.evaluate(() =>
        Boolean(
          Object.getOwnPropertyDescriptor(
            customElements.get(`mv-scatter-plot`)?.prototype ?? {},
            `title`,
          ),
        ),
      ),
    ).toBe(true)
    // a second copy of the bundle fails loudly instead of half-defining its tags
    expect(errors).toEqual([expect.stringContaining(`MatterViz elements loaded twice`)])
  })

  // the headline row on top, the viewer (with its docked site table, or alone once that's
  // closed) filling the rest of the host's height
  test(`mv-structure-diff fills a fixed-height host without overflowing it`, async ({
    page,
  }) => {
    const structure = readFileSync(`src/site/structures/Fe-BCC.json`, `utf8`)
    await page.route(`${origin}/`, (route) =>
      route.fulfill({
        contentType: `text/html`,
        body: page_html(`
          <mv-structure-diff style="height: 300px"></mv-structure-diff>
          <script>
            const diff = document.querySelector('mv-structure-diff')
            diff.reference = diff.target = ${structure}
          </script>
          <script type="module" src="/matterviz-elements.js"></script>`),
      }),
    )
    await page.goto(`${origin}/`)
    const element = page.locator(`mv-structure-diff`)
    await expect(element.locator(`.structure canvas`)).toBeVisible()
    // the host's height and bottom edge, then the viewer's and the docked site table's bottoms
    const fits = async (n_parts: number) => {
      const [height, host_bottom, ...bottoms] = await element.evaluate((node) => [
        node.getBoundingClientRect().height,
        ...[node, ...node.querySelectorAll(`.structure, .structure-site-sidebar`)].map(
          (part) => part.getBoundingClientRect().bottom,
        ),
      ])
      expect(height).toBe(300)
      expect(bottoms).toHaveLength(n_parts)
      for (const bottom of bottoms) expect(bottom).toBeCloseTo(host_bottom, 0)
    }
    await fits(2)
    await element.locator(`.structure-site-sidebar .close-btn`).first().click()
    await fits(1)
  })

  // WulffShape writes wulff_data from an effect reading its unset `structure`: a prop store whose
  // unset-key reads track every write re-ran that effect without end
  test(`mv-wulff-shape computes its shape once and writes it back`, async ({ page }) => {
    const [console_errors, page_errors] = [
      collect_console_errors(page),
      collect_page_errors(page),
    ]
    const facets = `[{"miller": [1, 0, 0], "energy": 2.2}, {"miller": [1, 1, 1], "energy": 1.9}]`
    await page.route(`${origin}/`, (route) =>
      route.fulfill({
        contentType: `text/html`,
        body: page_html(`
          <mv-wulff-shape facets='${facets}' lattice='[[3.84, 0, 0], [0, 3.84, 0], [0, 0, 3.84]]'></mv-wulff-shape>
          <script type="module" src="/matterviz-elements.js"></script>`),
      }),
    )
    await page.goto(`${origin}/`)
    const element = page.locator(`mv-wulff-shape`)
    await expect(element.locator(`canvas`)).toBeVisible()
    await expect
      .poll(() => element.evaluate((node) => Reflect.get(node, `wulff_data`)?.families.length))
      .toBe(2)
    expect(console_errors.filter((msg) => msg.includes(`svelte.dev/e/`))).toEqual([])
    expect(page_errors).toEqual([])
  })

  // from another origin (a CDN copy), the worker starts from a same-origin blob: shim instead
  // of falling back to the main thread
  for (const page_origin of [origin, `https://page.test`]) {
    const cross_origin = page_origin !== origin
    test(`mv-trajectory parses HDF5 in its worker${cross_origin ? ` from another origin` : ``}`, async ({
      page,
    }) => {
      const workers: string[] = []
      page.on(`worker`, (worker) => workers.push(worker.url()))
      const fallbacks: string[] = [] // check_blob_workers warns when it falls back
      page.on(
        `console`,
        (msg) => msg.text().includes(`main thread`) && fallbacks.push(msg.text()),
      )
      await page.route(`${page_origin}/`, (route) =>
        route.fulfill({
          contentType: `text/html`,
          body: page_html(`
            <mv-trajectory source="${origin}/trajectory.h5" style="height: 400px"></mv-trajectory>
            <script type="module" src="${origin}/matterviz-elements.js"></script>`),
        }),
      )
      await page.goto(`${page_origin}/`)

      const element = page.locator(`mv-trajectory`)
      await expect
        .poll(() => element.evaluate((node) => Reflect.get(node, `trajectory`)?.frame_count))
        .toBe(20)
      // same-origin: the parse worker starts from its own URL. Cross-origin: never from its URL
      // (browsers refuse that) but from a same-origin blob: shim
      const parse_workers = workers.filter((url) =>
        url.startsWith(`${origin}/assets/parse-hdf5-worker-`),
      )
      const blob_workers = workers.filter((url) => url.startsWith(`blob:${page_origin}/`))
      if (cross_origin) {
        expect(parse_workers).toEqual([])
        expect(blob_workers.length).toBeGreaterThan(0)
      } else expect(parse_workers.length).toBeGreaterThan(0)
      expect(fallbacks).toEqual([])
    })
  }

  test(`the bundle ships no unused three.js decoders`, () => {
    // three's DRACO/KTX2 decoders, which nothing in the bundle loads, aren't shipped
    expect(
      readdirSync(`${dist_dir}/assets`).filter((name) => /draco|basis/.test(name)),
    ).toEqual([])
  })
})
