// The dialog previewing the expansion of a CIF whose symmetry couldn't be verified
import CifPreview from '#lib/structure/CifPreview.svelte'
import Structure from '#lib/structure/Structure.svelte'
import type { ComponentProps } from 'svelte'
import { flushSync, mount, tick, unmount } from 'svelte'
import { expect, onTestFinished, test, vi } from 'vite-plus/test'
import { create_drop_event, doc_query, fire, set_select } from '../setup.ts'
import { make_crystal } from '../test-fixtures.ts'
import { scene_stub } from './scene-stub.ts'

vi.mock(`@threlte/core`, async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  Canvas: (await import(`./scene-stub.ts`)).Canvas,
}))
vi.mock(`#lib/structure/StructureScene.svelte`, () => import(`./scene-stub.ts`))

// Group 48 without a declared origin: its two choices put the copies of one Fe elsewhere
const block = `data_cell
${[`a`, `b`, `c`].map((axis) => `_cell_length_${axis} 5`).join(`\n`)}
${[`alpha`, `beta`, `gamma`].map((angle) => `_cell_angle_${angle} 90`).join(`\n`)}
_space_group_IT_number 48
loop_
_atom_site_label
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
Fe1 0.1 0.2 0.3`
const origins = [
  { hall_number: 228, label: `Pnnn:1` },
  { hall_number: 229, label: `Pnnn:2` },
]

const open_preview = async (settings: ComponentProps<typeof CifPreview>[`settings`]) => {
  // the canvas only mounts where WebGPU exists
  vi.stubGlobal(`navigator`, { gpu: {}, userAgent: ``, platform: `` })
  const props = { block, settings, listed: 1 }
  const component = mount(CifPreview, { target: document.body, props })
  onTestFinished(async () => {
    await unmount(component)
    scene_stub.all = []
    vi.unstubAllGlobals()
  })
  await fire(doc_query(`button[aria-haspopup="dialog"]`))
}
const second_site = () => scene_stub.props?.structure?.sites[1].abc

test(`choosing another origin expands the listed site with that setting`, async () => {
  await open_preview([...origins, { hall_number: 441, label: `P3121` }])
  await vi.waitFor(() => expect(second_site()).toStrictEqual([0.9, 0.8, 0.3]))
  const dialog = doc_query(`[aria-label="Unverified expansion"]`)
  const counts = `1 listed sites → 8 preview sites. The loaded structure is unchanged.`
  expect(dialog.textContent?.replaceAll(/\s+/g, ` `)).toContain(counts)
  const select = doc_query<HTMLSelectElement>(`select[aria-label="Crystal setting"]`)
  expect([...select.options].map(({ text }) => text)).toStrictEqual([
    `Pnnn:1`,
    `Pnnn:2`,
    `P3121`,
  ])
  set_select(select, `229`)
  await vi.waitFor(() => expect(second_site()).toStrictEqual([0.9, 0.8, 0.7]))
  // a setting that can't expand the block says so instead of showing the previous one
  set_select(select, `441`)
  await vi.waitFor(() =>
    expect(doc_query(`[role="alert"]`).textContent).toContain(`No matching CIF setting`),
  )
  expect(dialog.textContent).not.toContain(`preview sites`)
})

test(`a file dropped on the preview doesn't replace the loaded structure behind it`, async () => {
  await open_preview(origins.slice(0, 1))
  const reached_viewer = vi.fn()
  const dialog = doc_query(`[aria-label="Unverified expansion"]`)
  expect(dialog.querySelector(`select`)).toBeNull()
  expect(dialog.textContent).toContain(`Pnnn:1`)
  for (const type of [`dragenter`, `dragover`, `drop`]) {
    document.body.addEventListener(type, reached_viewer, { once: true })
    const event = create_drop_event(new File([`x`], `other.cif`), { type })
    dialog.dispatchEvent(event)
    await tick()
    expect(event.defaultPrevented, type).toBe(true)
    document.body.removeEventListener(type, reached_viewer)
  }
  expect(reached_viewer).not.toHaveBeenCalled()
})

// An unsized camera draws a wrongly zoomed first frame
test(`the scene is sized before the first resize report`, () => {
  vi.stubGlobal(`navigator`, { gpu: {}, userAgent: ``, platform: `` })
  const width = vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(320)
  const height = vi.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockReturnValue(240)
  const component = mount(Structure, {
    target: document.body,
    props: { structure: make_crystal(3, [[`Fe`, [0, 0, 0]]]) },
  })
  onTestFinished(async () => {
    await unmount(component)
    for (const spy of [width, height]) spy.mockRestore()
    scene_stub.all = []
    vi.unstubAllGlobals()
  })
  flushSync()
  expect(scene_stub.props).toMatchObject({ width: 320, height: 240 })
})
