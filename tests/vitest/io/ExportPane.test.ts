import { figure_sources } from 'svelte-widgets/export'
import ExportPane from '#lib/io/ExportPane.svelte'
import { type ComponentProps, mount, tick } from 'svelte'
import { beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { click_export, doc_query } from '../setup.ts'

type PaneProps = ComponentProps<typeof ExportPane>
const json = () => JSON.stringify({ components: [`Al`, `Cu`] }, null, 2)
// `wrapper` stands in for a viewer: its SVG is what the image sources serialize, beside the
// viewer's data as JSON
const mount_pane = ({ wrapper, ...rest }: PaneProps & { wrapper?: HTMLDivElement }) => {
  const sources = { ...figure_sources(() => wrapper?.querySelector(`svg`)), json }
  const props = { export_pane_open: true, filename: `figure`, sources, ...rest }
  return mount(ExportPane, { target: document.body, props })
}

describe(`ExportPane`, () => {
  let wrapper_div: HTMLDivElement

  beforeEach(() => {
    wrapper_div = document.createElement(`div`)
    const svg = document.createElementNS(`http://www.w3.org/2000/svg`, `svg`)
    svg.setAttribute(`viewBox`, `0 0 800 600`)
    wrapper_div.append(svg)
    document.body.append(wrapper_div)
    vi.clearAllMocks()
  })

  test.each([
    [`given filename`, {}, `figure`],
    [`default filename`, { filename: undefined }, `export`],
  ])(`SVG export uses the %s`, async (_desc, props, filename) => {
    const on_export = vi.fn()
    mount_pane({ wrapper: wrapper_div, on_export, ...props })
    await click_export(`SVG`)
    await vi.waitFor(() => expect(on_export).toHaveBeenCalledOnce())
    const [format, context] = on_export.mock.calls[0]
    expect([format, context.filename]).toStrictEqual([`svg`, `${filename}.svg`])
    expect(context.data).toContain(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"`,
    )
  })

  // each format is offered only when its source exists, and no source means no pane
  test.each<[string, PaneProps, string[], boolean]>([
    [`a figure with data`, {}, [`PNG`, `SVG`, `JSON`], true],
    [`data alone`, { sources: { json } }, [`JSON`], true],
    [`no source`, { sources: {} }, [], false],
    [`no format`, { export_formats: [] }, [], false],
  ])(`%s offers its own formats`, (_desc, props, formats, has_toggle) => {
    mount_pane({ wrapper: wrapper_div, ...props })
    const offered = (format: string) =>
      document.querySelector(`[aria-label="Download ${format}"]`)
    expect([`PNG`, `SVG`, `JSON`].filter(offered)).toStrictEqual(formats)
    expect(document.querySelector(`button.export-toggle`) !== null).toBe(has_toggle)
  })

  // the panel unmounts on close; what the user set in it must not reset
  test(`keeps the typed file name and Background choice across close and reopen`, async () => {
    mount_pane({ wrapper: wrapper_div })
    const fields = () => ({
      name: doc_query<HTMLInputElement>(`.export-destination input[type="text"]`),
      opaque: doc_query<HTMLInputElement>(`.export-grid input[type="checkbox"]`),
    })
    const { name, opaque } = fields()
    name.value = `my-figure`
    name.dispatchEvent(new Event(`input`, { bubbles: true }))
    opaque.click()
    const toggle = doc_query<HTMLButtonElement>(`button.export-toggle`)
    toggle.click()
    await tick()
    expect(document.querySelector(`.export-destination`)).toBeNull()
    toggle.click()
    await tick()
    expect([fields().name.value, fields().opaque.checked]).toStrictEqual([`my-figure`, true])
  })

  // the standard sections and formats take their names from the same overrides as the panel
  test(`labels rename the panel's text and the standard sections`, () => {
    mount_pane({ wrapper: wrapper_div, labels: { data: `Daten`, file_name: `Dateiname` } })
    const texts = (selector: string) =>
      Array.from(document.querySelectorAll(selector), (node) => node.textContent?.trim())
    expect(texts(`h4`)).toStrictEqual([`Image`, `Daten`])
    expect(texts(`.export-destination > label`)).toStrictEqual([`Dateiname`])
  })
})
