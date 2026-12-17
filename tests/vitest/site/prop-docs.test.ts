// Generated API reference: which components each demo page documents, and the (demos)
// layout rendering their svelte-widgets PropsTable from virtual:prop-docs
import Layout from '#root/src/routes/(demos)/+layout.svelte'
import { link_prop_types } from '#site/prop-type-links.ts'
import { source_href } from '#site/source-links.ts'
import { PAGE_COMPONENTS, page_components } from '#site/state.svelte.ts'
import prop_docs from 'virtual:prop-docs'
import { flushSync, mount } from 'svelte'
import { globSync } from 'node:fs'
import { describe, expect, test, vi } from 'vite-plus/test'
import { doc_query, library_prop_docs, PROP_DOCS_TIMEOUT } from '../setup.ts'

const route = vi.hoisted(() => ({ id: `` }))
vi.mock(`$app/state`, () => ({ page: { route } }))

const repo_root = `${import.meta.dirname}/../../..`

describe(`PropsTable page mapping`, () => {
  test.each([
    [`/(demos)/plot/scatter-plot`, [`ScatterPlot`]],
    [`/(demos)/plot/ternary`, [`TernaryPlot`]],
    [`/(demos)/(hide)/element-tile`, [`ElementTile`]],
    [`/(demos)/structure/xrd`, [`XrdPlot`, `SaedPattern`]],
  ])(`%s documents %j`, (route_id, expected) => {
    expect(page_components(route_id)).toEqual(expected)
    for (const name of expected) expect(prop_docs).toHaveProperty(name)
  })

  // pages whose last segment named no component (/plot, /guides) rendered an empty table
  test(`every demo page documents real components, every PAGE_COMPONENTS key is a page`, () => {
    const route_ids = globSync(`src/routes/**/+page.{svelte,md}`, { cwd: repo_root })
      .filter((file) => file.includes(`(demos)`))
      .map((file) => `/${file.split(`/`).slice(2, -1).join(`/`)}`)
    const routes = route_ids.map((id) => id.replaceAll(/\/\([^)]*\)/g, ``))
    expect(routes).toEqual(expect.arrayContaining(Object.keys(PAGE_COMPONENTS)))
    for (const route_id of route_ids) {
      for (const name of page_components(route_id))
        expect(prop_docs, route_id).toHaveProperty(name)
    }
  })
})

async function open_table(route_id: string) {
  // Warm the server's shared extraction so the waits cover only PropsTable's own fetch.
  await library_prop_docs()
  route.id = route_id
  mount(Layout, { target: document.body, props: {} })
  const details = doc_query<HTMLDetailsElement>(`details.props-table`)
  details.open = true
  details.dispatchEvent(new Event(`toggle`))
  flushSync()
  return details
}

test(
  `the demo layout loads the page component's props when opened`,
  { timeout: PROP_DOCS_TIMEOUT },
  async () => {
    const details = await open_table(`/(demos)/layout/property-filter`)
    expect(details.querySelector(`summary`)?.textContent).toBe(`Props of PropertyFilter`)
    await vi.waitFor(() => expect(details.querySelectorAll(`tbody tr`)).toHaveLength(13))
    expect(details.querySelector(`.table-scroll`)?.classList.contains(`bleed-1400`)).toBe(true)
    const label_row = [...details.querySelectorAll(`tbody tr`)].find((row) =>
      row.children[1]?.textContent?.trim().startsWith(`label`),
    )
    expect([...(label_row?.children ?? [])].map((cell) => cell.textContent?.trim())).toEqual([
      expect.any(String),
      `label required`,
      `string`,
      ``,
      `Label text (supports HTML)`,
    ])
  },
)

test(
  `Structure links individual types, including defaults and expandable signatures`,
  { timeout: PROP_DOCS_TIMEOUT },
  async () => {
    const table = await open_table(`/(demos)/structure/tensors`)
    const row = (prop: string) => {
      const found = [...table.querySelectorAll(`tbody tr`)].find(
        (entry) => entry.children[1]?.querySelector(`code`)?.textContent === prop,
      )
      if (!found) throw new Error(`Missing prop ${prop}`)
      return found
    }
    const links = (prop: string) =>
      [...row(prop).querySelectorAll(`a`)].map((link) => [link.textContent, link.href])
    await vi.waitFor(() => expect(links(`hidden_elements`)).toHaveLength(4))
    const element = [`ElementSymbol`, source_href(`ElementSymbol`)]
    expect(links(`hidden_elements`)).toEqual([
      [
        `Set`,
        `https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set`,
      ],
      element,
      [`SvelteSet`, `https://svelte.dev/docs/svelte/svelte-reactivity#SvelteSet`],
      element,
    ])
    expect(links(`isosurface_settings`)).toEqual([
      [
        `Partial`,
        `https://www.typescriptlang.org/docs/handbook/utility-types.html#partialtype`,
      ],
      [`IsosurfaceSettings`, source_href(`IsosurfaceSettings`)],
    ])
    expect(links(`site_table_props`).map(([name]) => name)).toEqual([
      `Partial`,
      `Omit`,
      `ComponentProps`,
      `SiteTable`,
    ])
    const toggle = row(`site_table_props`).querySelector(`button`)
    expect(table.querySelector(`button a`)).toBeNull()
    expect(toggle?.getAttribute(`aria-expanded`)).toBe(`false`)
    toggle?.click()
    flushSync()
    expect(toggle?.getAttribute(`aria-expanded`)).toBe(`true`)
    expect(links(`site_table_props`).at(-1)).toEqual([`SiteTable`, source_href(`SiteTable`)])
  },
)

test.each([
  [
    `(event: MouseEvent | KeyboardEvent) => Promise<HTMLDivElement>`,
    [`MouseEvent`, `KeyboardEvent`, `Promise`, `HTMLDivElement`],
  ],
  [
    `ReadonlyMap<ElementSymbol, Partial<Site>[]> & { Site?: 'Site' | "Set" }`,
    [`ReadonlyMap`, `ElementSymbol`, `Partial`, `Site`],
  ],
  [`ReturnType<typeof make_site> | UnknownType | Other.Site`, [`ReturnType`, `make_site`]],
  [`Pick<Site, 'Site' | 'ElementSymbol'> /* Set */`, [`Pick`, `Site`]],
] as const)(`links only references in %s without changing its text`, (signature, names) => {
  const table = document.createElement(`table`)
  table.innerHTML = `<tbody><tr><td></td><td></td><td><code></code></td></tr></tbody>`
  const code = table.querySelector(`code`)
  if (!code) throw new Error(`Missing type cell`)
  code.textContent = signature
  link_prop_types(table)
  expect(code.textContent).toBe(signature)
  expect([...code.querySelectorAll(`a`)].map((link) => link.textContent)).toEqual(names)
})
