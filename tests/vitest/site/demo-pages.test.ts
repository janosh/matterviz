// Docs pages and demo components against stubbed viewers: each test pins a bug in page wiring
import { goto } from '$app/navigation'
import * as lib from '#lib'
import * as open_module from '#lib/file-viewer/open.ts'
import type { OpenedMaterial } from '#lib/file-viewer/open.ts'
import ErrorPage from '#root/src/routes/+error.svelte'
import DemoHostTool from '#root/src/routes/(demos)/structure/host-tool/DemoHostTool.svelte'
import ElementsHub from '#root/src/routes/(demos)/elements/+page.svelte'
import GuidesHub from '#root/src/routes/(demos)/guides/+page.svelte'
import PeriodicTablePage from '#root/src/routes/(demos)/periodic-table/+page.svelte'
import PlotHub from '#root/src/routes/(demos)/plot/+page.svelte'
import SpectralHub from '#root/src/routes/(demos)/spectral/+page.svelte'
import ThermodynamicsHub from '#root/src/routes/(demos)/thermodynamics/+page.svelte'
import FacetGridPage from '#root/src/routes/(demos)/plot/facet-grid/+page.svelte'
import BrillouinZonePage from '#root/src/routes/(demos)/spectral/brillouin-zone/+page.svelte'
import RdfPage from '#root/src/routes/(demos)/structure/rdf/+page.svelte'
import SymmetryPage from '#root/src/routes/(demos)/structure/symmetry/+page.svelte'
import SynthesisPage from '#root/src/routes/(demos)/convex-hull/synthesis-planning/+page.svelte'
import PhaseDiagramPage from '#root/src/routes/(demos)/phase-diagram/+page.svelte'
import TernaryPage from '#root/src/routes/(demos)/phase-diagram/ternary/+page.svelte'
import PourbaixPage from '#root/src/routes/(demos)/phase-diagram/pourbaix/+page.svelte'
import IsosurfacePage from '#root/src/routes/(demos)/structure/isosurface/+page.svelte'
import MultiVolumePage from '#root/src/routes/(demos)/structure/multi-volume/+page.svelte'
import WulffPage from '#root/src/routes/(demos)/structure/wulff/+page.svelte'
import { auto_isosurface_settings, type IsosurfaceSettings } from '#lib/isosurface/types.ts'
import type { StructureView } from '#lib/structure/index.ts'
import * as symmetry from '#lib/symmetry/index.ts'
import { quaternary_files } from '#site/convex-hull/index.ts'
import { volumetric_files } from '#site/isosurfaces.ts'
import { binary_diagrams } from '#site/phase-diagrams.ts'
import { structure_files } from '#site/structures.ts'
import { pourbaix_systems } from '#site/pourbaix.ts'
import { ternary_system_files } from '#site/phase-diagrams/ternary/index.ts'
import { synthesis_demo_systems } from '#site/synthesis-planning/index.ts'
import CompositionDemo from '#site/CompositionDemo.svelte'
import ConvexHullDemo from '#site/ConvexHullDemo.svelte'
import FermiSurfaceDemo from '#site/FermiSurfaceDemo.svelte'
import OptimadeStructureViewer from '#site/OptimadeStructureViewer.svelte'
import { routes } from '#site/state.svelte.ts'
import { type Component, flushSync, mount as mount_page, unmount } from 'svelte'
import { afterEach, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { trigger_intersection } from '../environment.ts'
import { renderer_stub, reset_stub } from '../reactive-renderer-registry.ts'
import {
  create_drop_event,
  doc_query,
  query,
  set_input,
  set_select,
  settle,
} from '../setup.ts'
import { make_crystal, make_grid, make_molecule, make_volume } from '../test-fixtures.ts'
import { globSync, readFileSync } from 'node:fs'

// A mock of a module whose named components are the renderer stub
const { with_stubs } = vi.hoisted(() => ({
  with_stubs:
    (...names: string[]) =>
    async (import_original: () => Promise<object>) => {
      const { default: stub } = await import(`../reactive-renderer-stub.svelte`)
      return {
        ...(await import_original()),
        ...Object.fromEntries(names.map((name) => [name, stub])),
      }
    },
}))
vi.mock(`$app/state`, () => ({
  page: { url: new URL(`http://localhost/`), status: 404, error: { message: `Not found` } },
}))
vi.mock(`$app/navigation`, () => ({ goto: vi.fn(async () => {}) }))
vi.mock(`#lib`, with_stubs(`BrillouinZone`, `Structure`))
vi.mock(
  `#lib/phase-diagram/index.ts`,
  with_stubs(`IsobaricBinaryPhaseDiagram`, `IsobaricTernaryPhaseDiagram`),
)
vi.mock(`#lib/convex-hull/index.ts`, with_stubs(`ConvexHull`))
vi.mock(`#lib/fermi-surface/index.ts`, with_stubs(`FermiSurface`))
vi.mock(`#lib/synthesis-planning/index.ts`, with_stubs(`SynthesisPlanner`))
vi.mock(`#lib/symmetry/index.ts`, async (orig) => ({
  ...(await orig<object>()),
  ensure_moyo_wasm_ready: vi.fn(),
  analyze_structure_symmetry: () => Promise.reject(new Error(`wasm fetch failed`)),
}))

// A page left mounted after its test would write its state to the URL of the next ones
const mount: typeof mount_page = (...args) => {
  const instance = mount_page(...args)
  onTestFinished(() => unmount(instance))
  return instance
}

afterEach(() => {
  history.replaceState(null, ``, `/`)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  reset_stub()
})

const find_el = <T extends Element>(selector: string, pred: (el: T) => boolean) =>
  [...document.querySelectorAll<T>(selector)].find(pred)

// href="." resolved against the failing URL, so nested 404s linked to another missing page
test(`the error page links back to the site root`, () => {
  mount(ErrorPage, { target: document.body })
  expect(doc_query(`a[href="/"]`).textContent).toBe(`landing page`)
})

// a throwing parse of a half-typed composition used to take the whole demo down; the grid
// needs one heading id per chart mode, and percentages belong on their own card
test.each([`{Fe: 2`, `Xy`])(`invalid composition %j keeps the charts up`, (text) => {
  const props = { show_grid: true, show_interactive: true }
  mount(CompositionDemo, { target: document.body, props })
  const ids = [...document.querySelectorAll(`h2`)].map((heading) => heading.id)
  expect(ids).toStrictEqual([`as-pie-chart`, `as-bubble-chart`, `as-bar-chart`])
  const card_text = (name: string) =>
    find_el(`.composition-card`, (card) => card.querySelector(`h3`)?.textContent === name)
      ?.textContent
  expect(card_text(`Percentages`)).toContain(`%`)
  expect(card_text(`Pie Chart`)).not.toContain(`%`)
  const input = doc_query<HTMLInputElement>(`input`)
  const chart_count = document.querySelectorAll(`.composition-card svg`).length
  expect(chart_count).toBeGreaterThan(0)
  set_input(input, text)
  flushSync()
  expect(doc_query(`[role="alert"]`).textContent).toMatch(/\w/)
  expect(input.getAttribute(`aria-invalid`)).toBe(`true`)
  expect(document.querySelectorAll(`.composition-card svg`)).toHaveLength(chart_count)
  set_input(input, `{Fe: 2, O: 3}`)
  flushSync()
  expect(document.querySelector(`[role="alert"]`)).toBeNull()
  expect(input.getAttribute(`aria-invalid`)).toBe(`false`)
})

// A slow earlier load (the mount default, or a TDB fetch) resolving after a newer pick must
// not overwrite it, and a stale opened material is still disposed
const opened = (type: string, data: object) =>
  ({ type, data, dispose: vi.fn() }) as unknown as OpenedMaterial
const volume_result = (id: string) =>
  opened(`isosurface`, {
    structure: { ...make_crystal(4, [[`Na`, [0, 0, 0]]]), id },
    volumes: [make_volume(make_grid(2, 2, 2, 1))],
  })
const fermi_result = (label: string) => opened(`fermi_surface`, { isosurfaces: [], label })
const click_file = (pred: (name: string) => boolean) =>
  find_el<HTMLElement>(`.file-item`, (item) =>
    pred(item.querySelector(`.file-name`)?.textContent ?? ``),
  )?.click()
const click_other_file = () =>
  find_el<HTMLElement>(`.file-item`, (item) => !item.hasAttribute(`aria-current`))?.click()
const stub_open = (slow: Promise<never>) => {
  vi.spyOn(open_module, `open_material`)
    .mockReturnValueOnce(slow)
    .mockImplementation(async () => volume_result(`second`))
  return volume_result(`first`)
}
const serve_static = async (url: string) => new Response(readFileSync(`static${url}`))
type LoadRace = {
  name: string
  page: Component
  setup: (slow: Promise<never>) => unknown // stub the loaders, return the stale result
  pick: () => void
  read: () => unknown
  newer: unknown
}
test.each<LoadRace>([
  {
    name: `fermi surface`,
    page: FermiSurfaceDemo,
    setup: (slow: Promise<never>) => {
      vi.spyOn(lib, `open_material`)
        .mockReturnValueOnce(slow)
        .mockResolvedValue(fermi_result(`second`))
      return fermi_result(`first`)
    },
    pick: click_other_file,
    read: () => renderer_stub().read().fermi_data,
    newer: expect.objectContaining({ label: `second` }),
  },
  {
    name: `isosurface`,
    page: IsosurfacePage,
    setup: stub_open,
    pick: click_other_file,
    read: () => renderer_stub(0).read().structure, // the render-mode gallery mounts after it
    newer: expect.objectContaining({ id: `second` }),
  },
  {
    name: `multi-volume`,
    page: MultiVolumePage,
    setup: stub_open,
    pick: () => document.querySelectorAll<HTMLElement>(`.scenario-card`)[1].click(),
    read: () => renderer_stub().read().structure,
    newer: expect.objectContaining({ id: `second` }),
  },
  {
    name: `ternary phase diagram`,
    page: TernaryPage,
    setup: (slow: Promise<never>) => {
      for (const file of ternary_system_files) {
        const load = vi.spyOn(file, `load`)
        if (file.name === `Li-Mn-O.json.gz`) load.mockReturnValue(slow)
        else load.mockResolvedValue([])
      }
      return [{}]
    },
    pick: click_other_file,
    read: () => renderer_stub().read().title,
    newer: expect.stringMatching(/ · 0 entries$/),
  },
  {
    name: `binary phase diagram`,
    page: PhaseDiagramPage,
    setup: (slow: Promise<never>) => {
      vi.stubGlobal(`fetch`, vi.fn(serve_static).mockReturnValueOnce(slow))
      return new Response(JSON.stringify(binary_diagrams[`A-B`]))
    },
    pick: () => click_file((name) => name.endsWith(`Pb-Sn.json`)),
    read: () => document.querySelector(`.diagram-title`)?.textContent,
    newer: `Pb-Sn`,
  },
])(`$name: a slow earlier load does not overwrite a newer pick`, async (row) => {
  const first = Promise.withResolvers<unknown>()
  const stale = row.setup(first.promise as Promise<never>)
  mount(row.page, { target: document.body })
  flushSync()
  row.pick()
  await vi.waitFor(() => expect(row.read()).toStrictEqual(row.newer))
  first.resolve(stale)
  await settle()
  expect(row.read()).toStrictEqual(row.newer)
  if (stale instanceof Object && `dispose` in stale) expect(stale.dispose).toHaveBeenCalled()
})

// the page never loads moyo's WASM itself (the viewer's analysis runs in a worker), and a
// failed analysis shows its error instead of an endless spinner
test(`a failed symmetry analysis is reported instead of an endless spinner`, async () => {
  vi.stubEnv(`VITEST`, ``) // the viewer skips analysis under vitest
  const fixture = readFileSync(`static/structures/Bi2Zr2O8-Fm3m.json`, `utf8`)
  vi.stubGlobal(`fetch`, async () => new Response(fixture))
  vi.spyOn(console, `error`).mockImplementation(() => {})
  mount(SymmetryPage, { target: document.body })
  await vi.waitFor(() =>
    expect(document.querySelector(`.symmetry-grid pre`)?.textContent).toBe(
      `Symmetry analysis failed: wasm fetch failed`,
    ),
  )
  expect(document.querySelector(`.loading-placeholder`)).toBeNull()
  expect(symmetry.ensure_moyo_wasm_ready).not.toHaveBeenCalled()
})

// a bare ?file= pointed the viewer at /structures/ and left it blank (/structure shares the
// setter but can't mount in jsdom)
test(`symmetry page loads its default structure for a bare ?file=`, async () => {
  const fetch_spy = vi.fn<typeof fetch>(async () => new Response(`{}`))
  vi.stubGlobal(`fetch`, fetch_spy)
  history.replaceState(null, ``, `/?file=`)
  mount(SymmetryPage, { target: document.body })
  await vi.waitFor(() => expect(location.search).toBe(``)) // past url_state's pause
  expect(fetch_spy.mock.calls.map(([url]) => url)).toStrictEqual([
    `/structures/Bi2Zr2O8-Fm3m.json`,
  ])
})

// the viewer's source doubled as ?file=: a dropped local file kept the previous fixture there
test(`a file dropped on the symmetry viewer leaves ?file= out of the URL`, async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true }) // waits run, url_state's pause is skipped
  const fixture = readFileSync(`static/structures/Bi2Zr2O8-Fm3m.json`, `utf8`)
  const fetch_spy = vi.fn<typeof fetch>(async () => new Response(fixture))
  vi.stubGlobal(`fetch`, fetch_spy)
  const picked = structure_files.find(
    ({ name }) => name.endsWith(`.json`) && name !== `Bi2Zr2O8-Fm3m.json`,
  )?.name
  history.replaceState(null, ``, `/?file=${picked}`)
  mount(SymmetryPage, { target: document.body })
  const label = () => document.querySelector(`.demo-overlay-label`)?.textContent?.trim()
  await vi.waitFor(() => expect(label()).toBe(picked))
  const n_fetches = fetch_spy.mock.calls.length
  doc_query(`.structure`).dispatchEvent(
    create_drop_event(new File([fixture], `mine.json`, { type: `application/json` })),
  )
  await vi.waitFor(() => expect(label()).toBe(`mine.json`))
  vi.advanceTimersByTime(350) // past url_state's pause
  expect(location.search).toBe(``)
  // the viewer keeps showing the drop: its source was not re-pointed at the default fixture
  expect(fetch_spy).toHaveBeenCalledTimes(n_fetches)
  expect(fetch_spy.mock.lastCall?.[0]).toBe(`/structures/${picked}`)
})

// a dropped surface-energy JSON kept ?example= naming the example it replaced
test(`a file dropped on the Wulff demo clears ?example=`, async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true }) // waits run, url_state's pause is skipped
  const example = `Cube ↔ octahedron (illustrative)`
  history.replaceState(null, ``, `/?${new URLSearchParams({ example })}`)
  mount(WulffPage, { target: document.body })
  flushSync()
  const energies = {
    miller_list: [[1, 0, 0]],
    e_surf_list: [1],
    lattice: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  }
  const file = new File([JSON.stringify(energies)], `mine.json`)
  doc_query(`section.demo-2col`).dispatchEvent(create_drop_event(file))
  await vi.waitFor(() => expect(document.body.textContent).toContain(`from the dropped file`))
  vi.advanceTimersByTime(350) // past url_state's pause
  expect(location.search).toBe(``)
})

// an explicit empty ?facets= reached decode_facets, which reported it instead of keeping the
// example's facets; a malformed one is still reported
test.each([
  [``, null],
  [`1.0`, `?facets=: expected h.k.l or h.k.l*γ, got 1.0`],
])(`Wulff demo ?facets=%j reports %s`, (facets, error) => {
  history.replaceState(null, ``, `/?facets=${facets}`)
  mount(WulffPage, { target: document.body })
  flushSync()
  const notice = find_el(`p > strong`, (el) => el.textContent.startsWith(`?facets=`))
  expect(notice?.textContent ?? null).toBe(error)
})

// picks were looked up in structure_map (plain .json only), so CIF/POSCAR clicks did nothing
test.each([`.cif`, `.poscar`])(`picking a %s fixture loads it into the BZ viewer`, (ext) => {
  mount(BrillouinZonePage, { target: document.body })
  flushSync() // attach the LazyMount observers
  trigger_intersection(doc_query(`[aria-label="Try Your Own Structure"]`), true)
  flushSync()
  const item = find_el<HTMLElement>(`.try-own .file-item`, (el) =>
    el.textContent.trim().toLowerCase().endsWith(ext),
  )
  if (!item) throw new Error(`no ${ext} fixture in the picker`)
  item.click()
  flushSync()
  expect(renderer_stub().read().structure).toMatchObject({ lattice: expect.any(Object) })
})

// an abandoned system's load failure replaced the new one's planner and ended its spinner
test(`a system switched away from cannot report its load failure`, async () => {
  const [first_system, second_system] = synthesis_demo_systems
  const first = Promise.withResolvers<never>()
  const second = Promise.withResolvers<[]>()
  vi.spyOn(first_system, `load`).mockReturnValue(first.promise)
  vi.spyOn(second_system, `load`).mockReturnValue(second.promise)
  mount(SynthesisPage, { target: document.body })
  flushSync()
  // the systems are a FilePicker; pick the second one
  const items = [...document.querySelectorAll<HTMLElement>(`.file-item`)]
  items.find((item) => item.textContent?.includes(second_system.label))?.click()
  first.reject(new Error(`first system failed`))
  await settle(1)
  expect(document.querySelector(`p.error`)).toBeNull()
  expect(document.body.textContent).toContain(`Loading ${second_system.label}`)
  second.resolve([])
  await vi.waitFor(() => expect(document.body.textContent).not.toContain(`Loading`))
})

// panels' x/y series were handed to Histogram, which bins `values` and threw on undefined.
// Mounts 4 panels per plot type: ~0.7 s locally but 3.3-4.8 s on CI runners.
test(`the facet grid renders every plot type`, () => {
  mount(FacetGridPage, { target: document.body })
  const select = doc_query<HTMLSelectElement>(`.demo-controls select`)
  expect(select.options.length).toBeGreaterThan(4)
  for (const { value } of select.options) {
    set_select(select, value)
    expect(document.querySelectorAll(`.facet-panel`), value).toHaveLength(4)
  }
})

// the demo trajectory drifts atoms along a lattice vector and threw for a dropped molecule
test(`the host-tool demo offers no predicted trajectory for a molecule`, () => {
  const structure = make_molecule([
    [`H`, [0, 0, 0]],
    [`H`, [0.74, 0, 0]],
  ])
  const callbacks = { set_overlay_visible: vi.fn(), start_run: vi.fn() }
  const props = { prediction: null, overlay_visible: false, structure, ...callbacks }
  mount(DemoHostTool, { target: document.body, props })
  const is_show = (btn: HTMLButtonElement) => btn.textContent === `Show predicted trajectory`
  expect(find_el(`button`, is_show)?.disabled).toBe(true)
})

// LazyMount labels name their regions: repeats ("Highlighted Entries" thrice) left screen
// readers' landmark lists ambiguous. Literal labels are scanned in every route, labels built
// in loops checked on mounted pages ("brillouin zone" per BZ example, two "Density" tables)
test(`no route repeats a literal LazyMount label`, () => {
  for (const file of globSync(`src/routes/**/*.{svelte,md}`)) {
    const labels = [
      ...readFileSync(file, `utf8`).matchAll(/<LazyMount\b[^<]*?\slabel="(?<label>[^"{]+)"/g),
    ]
    expect(
      labels.length - new Set(labels.map((match) => match.groups?.label)).size,
      file,
    ).toBe(0)
  }
})
// Auto padding sizes a plot's left and bottom sides to its tick labels and axis titles; a demo
// pinning them to a number clipped or crowded the titles, so demos pin only the top and right
// sides they reserve for legends and colour bars
test(`no demo pins a plot's left or bottom padding`, () => {
  const files = globSync(`src/routes/(demos)/**/*.{svelte,md}`)
  expect(files.length).toBeGreaterThan(20)
  for (const file of files) {
    const pinned = readFileSync(file, `utf8`).match(/padding(?:=\{\{| = \{)[^}]*\b[lb]:\s*\d/g)
    expect(pinned, file).toBeNull()
  }
})
test.each([BrillouinZonePage, PeriodicTablePage])(`%# region names are unique`, (demo) => {
  // LazyMount names the regions before intersection. Keep the offscreen tables unmounted.
  vi.spyOn(IntersectionObserver.prototype, `observe`).mockImplementation(() => {})
  mount(demo, { target: document.body })
  const regions = [...document.querySelectorAll(`[role="region"]`)]
  const names = new Set(regions.map((region) => region.getAttribute(`aria-label`)))
  expect(regions.length).toBeGreaterThan(3)
  expect(names.size).toBe(regions.length)
})

// buttons were tinted by their list position while RdfPlot colors series by selection order
test(`RDF compare buttons share their series' color`, () => {
  mount(RdfPage, { target: document.body })
  const button = (label: string) =>
    find_el<HTMLButtonElement>(
      `.demo-controls button`,
      (btn) => btn.textContent.trim() === label,
    )
  const first_color = button(`Al₂Lu`)?.style.background
  expect(first_color).toMatch(/\w/)
  button(`Al₂Lu`)?.click() // deselect
  button(`Al₂Lu`)?.click() // reselect: the selection order is now [Pd, Al₂Lu]
  flushSync()
  expect(button(`Pd`)?.style.background).toBe(first_color)
  expect(button(`Al₂Lu`)?.style.background).not.toBe(first_color)
  button(`Element Pairs`)?.click() // pair curves aren't colored per structure
  flushSync()
  expect(button(`Pd`)?.style.background).toBe(``)
})

// a dropped local file has no fixture to name: ?file= pointed reloads at a missing fixture
// URL writes land once the state rests and only when the URL changes
test(`fermi surface loads write ?file= only for site fixtures`, () => {
  vi.useFakeTimers()
  vi.spyOn(lib, `open_material`).mockReturnValue(new Promise(() => {}))
  mount(FermiSurfaceDemo, { target: document.body, props: { sync_url: true } })
  flushSync()
  const { on_file_load } = renderer_stub().read()
  if (typeof on_file_load !== `function`)
    throw new TypeError(`FermiSurface got no on_file_load`)
  const search_after = (meta: object): string => {
    on_file_load(meta)
    flushSync()
    vi.runAllTimers()
    return location.search
  }
  // a dropped file names no fixture, so the param goes
  expect(
    search_after({ source_filename: `mine.bxsf`, file: new File([`x`], `mine.bxsf`) }),
  ).toBe(``)
  const fixture = { source_filename: `pb.bxsf.gz`, source_url: `/fermi-surfaces/pb.bxsf.gz` }
  const write = vi.spyOn(history, `replaceState`).mockClear()
  expect(search_after(fixture)).toBe(`?file=pb.bxsf.gz`)
  expect(search_after(fixture)).toBe(`?file=pb.bxsf.gz`)
  expect(write).toHaveBeenCalledOnce() // the same fixture again: nothing to write
})

// a drop onto the quaternary hull overwrote its cached system, so re-picking it showed the drop
// The first system's fixture is stubbed: importing the real one (650 KB gzipped JSON, inflated
// and transformed into a module) outlasted the wait on a busy machine
test(`a file dropped on the demo hull leaves the cached system intact`, async () => {
  const fixture = [
    { composition: { Li: 1, O: 1 }, energy: -1 },
    { composition: { Co: 1, Ni: 1 }, energy: -2 },
  ]
  const load = vi.spyOn(
    quaternary_files,
    `/src/site/convex-hull/quaternaries/Li-Co-Ni-O.json.gz`,
  )
  load.mockResolvedValue({ default: fixture })
  mount(ConvexHullDemo, { target: document.body })
  await vi.waitFor(() => expect(renderer_stub().read().entries).toStrictEqual(fixture))
  const { on_file_load } = renderer_stub().read()
  if (typeof on_file_load !== `function`) throw new TypeError(`ConvexHull got no on_file_load`)
  const dropped = [{ composition: { Li: 1 }, energy: 0 }]
  on_file_load({ entries: dropped, filename: `mine.json` })
  flushSync()
  expect(renderer_stub().read()).toMatchObject({
    entries: dropped,
    controls: { title: `mine.json` },
  })
  expect(document.querySelector(`.file-item[aria-current]`)).toBeNull()
  click_file((name) => name.includes(`Li-Co-Ni-O`)) // re-pick the system dropped onto
  await vi.waitFor(() => expect(renderer_stub().read().entries).toStrictEqual(fixture))
  expect(load).toHaveBeenCalledOnce() // from the cache, not loaded again
})

// the lookup of an unknown ?file= (a stale link) came back empty and left the page blank, and
// the fallback fixture must not inherit the stale link's isovalue
test.each([
  [`missing.cube.gz`, false],
  [volumetric_files[0].name, true],
])(
  `isosurface ?file=%s loads the first fixture, applying ?isovalue: %s`,
  async (file, applied) => {
    const open = vi.spyOn(open_module, `open_material`).mockResolvedValue(volume_result(`x`))
    history.replaceState(null, ``, `/?file=${file}&isovalue=0.123`)
    mount(IsosurfacePage, { target: document.body })
    flushSync()
    expect(open).toHaveBeenCalledWith(volumetric_files[0].url)
    await settle()
    const { isosurface_settings } = renderer_stub(0).read() as {
      isosurface_settings: IsosurfaceSettings
    }
    expect(isosurface_settings.interpolation).toBe(`cubic`)
    expect(isosurface_settings.layers[0].isovalue === 0.123).toBe(applied)
  },
)

// the render-mode gallery is one multi-view viewer of the caffeine LUMO, mounted once in view
test(`the isosurface render-mode gallery is one lazily mounted multi-view viewer`, async () => {
  vi.spyOn(open_module, `open_material`).mockResolvedValue(volume_result(`x`))
  mount(IsosurfacePage, { target: document.body })
  flushSync()
  const gallery = doc_query(`[aria-label="Caffeine LUMO render modes"]`)
  expect(gallery.querySelector(`.placeholder`)).not.toBeNull()
  await settle()
  expect(gallery.querySelector(`.placeholder`)).toBeNull()
  const viewer = renderer_stub(1)
  expect(viewer.read()).toMatchObject({
    source: `/isosurfaces/caffeine-LUMO.cube.gz`,
    isosurface_settings: { interpolation: `cubic` },
    multi_view: true,
  })
  const volume = make_volume(make_grid(2, 2, 2, 1))
  viewer.write(`isosurface_settings`, auto_isosurface_settings(volume))
  flushSync()
  const views = viewer.read().views as StructureView[]
  expect(
    views.every((view) => view.projection === undefined && view.direction === undefined),
  ).toBe(true)
  expect(
    views.map(({ scene_props, isosurface_settings }) => [
      isosurface_settings?.surface_finish,
      scene_props?.depth_cue,
      isosurface_settings?.layers?.map(({ opacity, volume_id }) => [opacity, volume_id]),
    ]),
  ).toStrictEqual([
    [`satin`, 0, [[1, volume.id]]],
    [`translucent_shell`, 0, [[0.5, volume.id]]],
    [`chalk`, 0, [[1, volume.id]]],
    [`satin`, 0.65, [[1, volume.id]]],
    [`translucent_shell`, 0.65, [[0.5, volume.id]]],
    [`chalk`, 0.65, [[1, volume.id]]],
  ])
  const { on_error, source } = viewer.read()
  if (typeof on_error !== `function`) throw new TypeError(`Gallery has no error handler`)
  on_error({ source_url: source, error_msg: `Volume unavailable` })
  flushSync()
  expect(gallery.querySelector(`[role=alert]`)?.textContent).toContain(`Volume unavailable`)
  query(gallery, `button`, HTMLButtonElement).click()
  flushSync()
  expect(gallery.querySelector(`[role=alert]`)).toBeNull()
  expect(renderer_stub(2).read().source).toBe(source)
})

// dropped local files wrote ?file=<their name>, so a reload asked for a missing fixture
test(`a file dropped on the isosurface viewer leaves ?file= out of the URL`, () => {
  vi.useFakeTimers()
  vi.spyOn(open_module, `open_material`).mockReturnValue(new Promise(() => {}))
  mount(IsosurfacePage, { target: document.body })
  flushSync()
  vi.runAllTimers()
  expect(location.search).toBe(`?file=${volumetric_files[0].name}`)
  const { on_file_load } = renderer_stub().read()
  if (typeof on_file_load !== `function`) throw new TypeError(`Structure got no on_file_load`)
  on_file_load({ source_filename: `mine.cube`, file: new File([`x`], `mine.cube`) })
  flushSync()
  vi.runAllTimers()
  expect(location.search).toBe(``)
})

// diagrams removed from the site (Al-Cu, Cu-Zn, ...) quietly showed the A-B example on old links
test.each([
  [`Al-Cu.json`, `A-B`, `No built-in phase diagram named Al-Cu.json, showing A-B.json`],
  [`Pb-Sn.json`, `Pb-Sn`, null],
])(`binary phase diagram ?file=%s shows %s`, async (file, title, error) => {
  vi.stubGlobal(`fetch`, serve_static)
  history.replaceState(null, ``, `/?file=${file}`)
  mount(PhaseDiagramPage, { target: document.body })
  await vi.waitFor(() => expect(doc_query(`.diagram-title`).textContent).toBe(title))
  expect(document.querySelector(`.demo-error-message`)?.textContent ?? null).toBe(error)
})

test(`a file dropped on the binary phase diagram leaves ?file= out of the URL`, async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true }) // waits run, url_state's pause is skipped
  vi.stubGlobal(`fetch`, serve_static)
  mount(PhaseDiagramPage, { target: document.body })
  await vi.waitFor(() => expect(doc_query(`.diagram-title`).textContent).toBe(`A-B`))
  // spied before the drops: a debounced ?file= write during the waits below must be seen
  const write = vi.spyOn(history, `replaceState`).mockClear()
  const drop = (diagram: object) => {
    const file = new File([JSON.stringify(diagram)], `mine.json`)
    doc_query(`.diagram-container`).dispatchEvent(create_drop_event(file))
  }
  // an incomplete diagram is reported instead of crashing the page's caption
  drop({ format: `binary-phase-diagram/2`, components: [`Mi`, `Ne`] })
  await vi.waitFor(() =>
    expect(doc_query(`.demo-error-message`).textContent).toContain(`Invalid phase diagram`),
  )
  expect(doc_query(`.diagram-title`).textContent).toBe(`A-B`)
  drop(binary_diagrams[`Pb-Sn`])
  await vi.waitFor(() => expect(doc_query(`.diagram-title`).textContent).toBe(`Pb-Sn`))
  expect(document.querySelector(`.demo-error-message`)).toBeNull()
  vi.advanceTimersByTime(350) // past url_state's pause
  expect(write).not.toHaveBeenCalled()
  expect(location.search).toBe(``)
})

// a dropped pymatgen file kept ?system= naming the last preset while the chart showed the drop
test(`a file dropped on the Pourbaix demo clears ?system=`, async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true }) // waits run, url_state's pause is skipped
  history.replaceState(
    null,
    ``,
    `/?${new URLSearchParams({ system: Object.keys(pourbaix_systems)[1] })}`,
  )
  mount(PourbaixPage, { target: document.body })
  flushSync()
  const zinc = [
    { composition: { Zn: 1 }, energy: 0 },
    { composition: { Zn: 1, O: 1 }, energy: -3.25 },
    { entry_type: `Ion`, entry: { ion: { Zn: 1, charge: 2 }, energy: -1.48, name: `Zn[2+]` } },
  ]
  const file = new File([JSON.stringify(zinc)], `zinc.json`)
  doc_query(`section.controls ~ div`).dispatchEvent(create_drop_event(file))
  const offered = () => [...document.querySelectorAll(`option`)].map((opt) => opt.value)
  await vi.waitFor(() => expect(offered()).toContain(`Zn^2+`))
  expect(document.querySelector(`.file-item[aria-current]`)).toBeNull()
  vi.advanceTimersByTime(350) // past url_state's pause
  expect(location.search).toBe(``)
  // the drop reset the pick to the first preset: picking that one still replaces the drop
  click_file((name) => name === Object.keys(pourbaix_systems)[0])
  flushSync()
  expect(offered()).not.toContain(`Zn^2+`)
})

// the /plot hub never linked /plot/eos: each hub page links every route under its prefixes
test.each([
  [PlotHub, [`/plot/`]],
  [SpectralHub, [`/spectral/`]],
  [GuidesHub, [`/guides/`, `/papers`, `/acknowledgements`]],
  [ThermodynamicsHub, [`/convex-hull`, `/phase-diagram`]],
  [ElementsHub, [`/periodic-table`, `/composition`]],
])(`hub %# links all its pages`, (hub, prefixes) => {
  mount(hub, { target: document.body })
  const hrefs = [...document.querySelectorAll(`a`)].map((link) => link.getAttribute(`href`))
  const pages = routes.filter(({ route }) =>
    prefixes.some((prefix) => route.startsWith(prefix)),
  )
  expect(pages.length).toBeGreaterThan(0)
  expect(hrefs).toStrictEqual(expect.arrayContaining(pages.map(({ route }) => route)))
})

// Enter in the empty ID box navigated to /optimade-, a 404, though Fetch was disabled
test(`Enter in an empty OPTIMADE ID box does not navigate`, () => {
  vi.stubGlobal(`fetch`, () => new Promise(() => {})) // providers never load
  mount(OptimadeStructureViewer, { target: document.body })
  const input = doc_query<HTMLInputElement>(`input.structure-input`)
  const press_enter = () =>
    input.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }))
  vi.mocked(goto).mockClear()
  press_enter()
  expect(goto).not.toHaveBeenCalled()
  set_input(input, `mp-149`)
  press_enter()
  expect(goto).toHaveBeenCalledWith(`/optimade-mp-149`, expect.any(Object))
})
