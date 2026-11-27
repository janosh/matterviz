import BrillouinZoneControls from '#lib/brillouin/BrillouinZoneControls.svelte'
import { mount, tick } from 'svelte'
import { DEFAULTS } from '#lib/settings.ts'
import { doc_query, reset_section, set_input } from '../setup.ts'
import { expect, test } from 'vite-plus/test'

test(`Brillouin zone controls preserve slider precision, edit hex colors and reset values`, async () => {
  mount(BrillouinZoneControls, {
    target: document.body,
    props: { controls_open: true, edge_width: 0.019, show_ibz: true },
  })

  const width_input = doc_query<HTMLInputElement>(`input[type="range"][step="0.001"]`)
  expect(width_input.previousElementSibling?.textContent).toBe(`0.019`)
  await reset_section(`edges`)
  expect(width_input.value).toBe(String(DEFAULTS.brillouin.edge_width))
  for (const label of [`Surface color`, `Edge color`, `IBZ color`]) {
    const hex = doc_query<HTMLInputElement>(`input[aria-label="${label} hex"]`)
    const picker = doc_query<HTMLInputElement>(`input[aria-label="${label}"]`)
    const initial = picker.value
    set_input(hex, `#wrong`)
    await tick()
    expect(hex.getAttribute(`aria-invalid`)).toBe(`true`)
    expect(picker.value).toBe(initial)
    hex.value = `#abc`
    hex.dispatchEvent(new Event(`change`, { bubbles: true }))
    await tick()
    expect([hex.value, picker.value]).toEqual([`#aabbcc`, `#aabbcc`])
  }
})
