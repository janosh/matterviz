import element_data from '#lib/element/data.ts'
import ElementStats from '#lib/element/ElementStats.svelte'
import { flushSync, mount } from 'svelte'
import { describe, expect, test } from 'vite-plus/test'

describe(`ElementStats`, () => {
  test(`renders an element's properties and their units`, () => {
    mount(ElementStats, { target: document.body, props: { element: element_data[25] } })
    const values = [...document.querySelectorAll(`section > strong`)].map((node) =>
      node.textContent?.trim(),
    )
    expect(values).toStrictEqual([`55.8`, `7.87`, `Solid`, `~5000 BC`])
    const units = [...document.querySelectorAll(`abbr`)].map((abbr) => abbr.textContent)
    expect(units).toStrictEqual([`(u)`, `(g/cm³)`])
  })

  // the outgoing element lingers in its own layer while the new one fades in over it
  test(`hovering a new element crossfades the old and new stats`, () => {
    const props = $state({ element: element_data[0] })
    mount(ElementStats, { target: document.body, props })
    props.element = element_data[1]
    flushSync()
    const headings = [...document.querySelectorAll(`.element-stats > .layer h2`)].map(
      (heading) => heading.textContent?.replaceAll(/\s+/g, ` `).trim(),
    )
    expect(headings.toSorted()).toStrictEqual([
      `1 - Hydrogen diatomic nonmetal`,
      `2 - Helium noble gas`,
    ])
  })
})
