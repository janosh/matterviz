import { goto } from '$app/navigation'
import type { NavGroup } from '#site/state.svelte.ts'
import {
  group_nav_routes,
  latest_load,
  loaded_fixture,
  NAV_GROUPS,
  nav_routes,
  normalize_static_url,
  open_element_page,
  url_selection,
} from '#site/state.svelte.ts'
import element_data from '#lib/element/data.ts'
import { flushSync } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'

vi.mock(`$app/navigation`, () => ({ goto: vi.fn() }))

test.each([
  [`/phase-diagram.html#section`, `/phase-diagram#section`],
  [`/plot/histogram.html?bins=20`, `/plot/histogram?bins=20`],
  [`/index.html#overview`, `/#overview`],
  [`https://matterviz.org/structure.html`, `https://matterviz.org/structure`],
  [`/already-extensionless`, `/already-extensionless`],
])(`normalize_static_url(%s)`, (url, expected) =>
  expect(normalize_static_url(url)).toBe(expected),
)

// the URL's value when it is one of the options, else `initial` (default: the first option).
// Picks by a FilePicker click or by setting value write back, the initial option dropping
// the param
test(`url_selection takes the URL's pick, writes later ones back, its picker lists the options`, () => {
  vi.useFakeTimers()
  history.replaceState(null, ``, `/structure?file=old.cif&view=slice`)
  const write = vi.spyOn(history, `replaceState`)
  const options = [`new.cif`, `old.cif`]
  const make = () => ({
    file: url_selection(`file`, options),
    unknown: url_selection(`view`, options),
    absent: url_selection(`absent`, options, `old.cif`),
  })
  let picks: ReturnType<typeof make> | undefined
  const cleanup = $effect.root(() => void (picks = make()))
  flushSync()
  if (!picks) throw new Error(`no selections`)
  const { file, unknown, absent } = picks
  expect([file.value, unknown.value, absent.value]).toStrictEqual([
    `old.cif`,
    `new.cif`,
    `old.cif`,
  ])

  const label = (name: string) => name.slice(0, 3)
  const { files, active_files, on_click } = file.picker(`cif`, label)
  expect(files).toStrictEqual([
    { name: `new`, url: ``, type: `cif` },
    { name: `old`, url: ``, type: `cif` },
  ])
  expect(active_files).toStrictEqual([`old`])
  vi.runAllTimers()
  write.mockClear() // the mount's own write drops ?view=slice, which names no option
  on_click(files[0])
  expect(file.value).toBe(`new.cif`)
  expect(file.picker(`cif`).active_files).toStrictEqual([`new.cif`])
  absent.value = `new.cif`
  flushSync()
  vi.runAllTimers()
  expect(location.search).toBe(`?absent=new.cif`)
  expect(write).toHaveBeenCalledTimes(2) // one per changed selection
  cleanup()
  vi.useRealTimers()
})

// only a URL load names a fixture `?file=` can reload; a dropped local file names none
test.each([
  [{ source_filename: `TiO2.cif`, source_url: `/structures/TiO2.cif` }, `TiO2.cif`],
  [{ source_filename: `mine.cif`, file: new File([``], `mine.cif`) }, null],
  [{}, null],
])(`loaded_fixture(%j) = %j`, (meta, expected) => expect(loaded_fixture(meta)).toBe(expected))

test(`open_element_page navigates to the lower-cased element slug`, () => {
  open_element_page(element_data[25])
  expect(goto).toHaveBeenLastCalledWith(`/iron`)
})

describe(`group_nav_routes`, () => {
  const groups: NavGroup[] = [
    { label: `Structure`, href: `/structure`, prefixes: [`/structure`, `/neb`] },
    { label: `Plots`, href: `/plot`, prefixes: [`/plot`] },
  ]

  test(`orders children by prefix, then path, and drops empty groups`, () => {
    const result = group_nav_routes(
      [`/plot/scatter`, `/neb`, `/structure/slab`, `/structure`, `/plot`],
      groups,
    )
    expect(result).toStrictEqual([
      {
        label: `Structure`,
        href: `/structure`,
        children: [
          { href: `/structure/slab`, label: `Slab`, section: undefined },
          { href: `/neb`, label: `NEB`, section: undefined },
        ],
      },
      {
        label: `Plots`,
        href: `/plot`,
        children: [{ href: `/plot/scatter`, label: `Scatter`, section: undefined }],
      },
    ])
    expect(group_nav_routes([`/neb`], groups)).toHaveLength(1)
    expect(group_nav_routes([], groups)).toStrictEqual([])
  })

  test(`a prefix matches whole segments only`, () => {
    expect(() => group_nav_routes([`/plotter`], groups)).toThrow(
      `routes not in any NAV_GROUPS entry: /plotter`,
    )
  })

  test(`the first group claims a route shared by two prefixes`, () => {
    const overlapping = [...groups, { label: `Again`, href: `/again`, prefixes: [`/neb`] }]
    const result = group_nav_routes([`/neb`, `/neb/demo`], overlapping)
    expect(result).toStrictEqual([
      {
        label: `Structure`,
        children: [
          { href: `/neb`, label: `NEB`, section: undefined },
          { href: `/neb/demo`, label: `Demo`, section: undefined },
        ],
      },
    ])
  })

  test(`every real route is either hidden or in a group`, () => {
    // nav_routes is built at import time from the route glob and throws on unclaimed routes
    const all_children = nav_routes.flatMap(({ children }) => children.map(({ href }) => href))
    expect(all_children).toContain(`/structure/slab`)
    expect(all_children).toContain(`/acknowledgements`)
    expect(nav_routes.find(({ href }) => href === `/guides`)).toMatchObject({
      label: `Guides`,
      children: expect.arrayContaining([
        { href: `/guides/custom-elements`, label: `Custom elements` },
        { href: `/guides/notebooks`, label: `Notebooks` },
        { href: `/guides/external-apis`, label: `External APIs` },
        { href: `/guides/vscode`, label: `VS Code` },
        { href: `/papers`, label: `Papers` },
        { href: `/acknowledgements`, label: `Acknowledgements` },
      ]),
    })
    expect(all_children.some((route) => route.startsWith(`/layout`))).toBe(false)
    expect(all_children.some((route) => route.startsWith(`/test`))).toBe(false)
    expect(new Set(all_children).size).toBe(all_children.length)
    expect(nav_routes.map(({ label }) => label)).toStrictEqual(
      NAV_GROUPS.map(({ label }) => label),
    )
    // every group label links its hub page
    expect(nav_routes.map(({ href }) => href)).toStrictEqual(
      NAV_GROUPS.map(({ href }) => href),
    )
    // electronic-only, then phonon-only, then shared electronic/phonon demos, each run under
    // its own dropdown heading (this order puts the two-column break on a heading)
    const shared = `Electronic & phonon`
    expect(
      nav_routes
        .find(({ href }) => href === `/spectral`)
        ?.children.map(({ href, section }) => [href, section]),
    ).toStrictEqual(
      [
        [`electronic-structure`, `Electronic`],
        [`fermi-surface`, `Electronic`],
        [`cohp`, `Electronic`],
        [`ir-raman`, `Phonon`],
        [`phonon-mode-explorer`, `Phonon`],
        [`brillouin-zone`, shared],
        [`bands`, shared],
        [`dos`, shared],
        [`bands-and-dos`, shared],
        [`brillouin-bands-dos`, shared],
      ].map(([slug, section]) => [`/spectral/${slug}`, section]),
    )
    // every Structure and Plots demo sits under a heading, each heading shown once, in order
    const section_runs = (href: string) =>
      nav_routes
        .find((group) => group.href === href)
        ?.children.map(({ section }) => section)
        .filter((section, idx, sections) => section !== sections[idx - 1])
    expect(section_runs(`/structure`)).toStrictEqual([
      `Viewing`,
      `Building`,
      `Analysis`,
      `Dynamics`,
    ])
    expect(section_runs(`/plot`)).toStrictEqual([
      `Charts`,
      `Matrices & grids`,
      `Hierarchies & flows`,
      `Color`,
      `Recipes`,
    ])
  })

  test(`every section prefix is a real route and two-column dropdowns break between sections`, () => {
    const all_hrefs = new Set(
      nav_routes.flatMap(({ children }) => children.map(({ href }) => href)),
    )
    const section_prefixes = NAV_GROUPS.flatMap(({ sections = {} }) =>
      Object.values(sections).flat(),
    )
    expect(section_prefixes.filter((prefix) => !all_hrefs.has(prefix))).toStrictEqual([])
    // svelte-widgets Nav fills columns top to bottom, ceil(items / 2) rows each, once a
    // dropdown has more than 10 items (links plus one heading per section run)
    for (const { label, children } of nav_routes) {
      const items = children.flatMap((child, idx) =>
        child.section && child.section !== children[idx - 1]?.section
          ? [`heading`, `link`]
          : [`link`],
      )
      if (items.length <= 10) continue
      expect(items[Math.ceil(items.length / 2)], label).toBe(`heading`)
    }
  })
})

test(`latest_load: only the newest load stays current, cancel supersedes all`, () => {
  const loads = latest_load()
  const [first, second] = [loads.start(), loads.start()]
  expect([first(), second()]).toStrictEqual([false, true])
  loads.cancel()
  expect([first(), second(), loads.start()()]).toStrictEqual([false, false, true])
})
