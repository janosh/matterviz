import type { InfoPaneCard } from '#lib/overlays/index.ts'
import InfoPaneCards from '#lib/overlays/InfoPaneCards.svelte'
import { flushSync, mount, unmount } from 'svelte'
import { describe, expect, test } from 'vite-plus/test'
import { doc_query, set_input } from '../setup.ts'

const card = (idx: number) => ({
  title: `Card ${idx}`,
  rows: [{ label: `Label`, value: `Value ${idx}` }],
})
const titles = () =>
  [...document.querySelectorAll(`.info-card h4`)].map((element) => element.textContent?.trim())

describe(`InfoPaneCards`, () => {
  test(`renders duplicate unkeyed rows; the filter matches rendered text, not markup`, async () => {
    const same = { label: `Same`, value: `Value` }
    const forces = { label: `F<sub>max</sub>`, value: `1 eV/&Aring;` }
    const filtered = mount(InfoPaneCards, {
      target: document.body,
      props: {
        cards: [
          { title: `Card`, rows: [same, same] },
          { title: `Forces`, rows: [forces] },
        ],
        filter_placeholder: `Filter cards`,
        empty_label: `info`,
      },
    })
    expect(document.querySelectorAll(`.info-row`)).toHaveLength(3)
    for (const [query, expected] of [
      [`fmax`, [`Forces`]],
      [`eV/Å`, [`Forces`]],
      [`sub`, []], // tag names are markup, not text
    ] as const) {
      set_input(doc_query<HTMLInputElement>(`input.info-filter`), query)
      flushSync()
      expect(titles(), query).toStrictEqual(expected)
    }
    expect(doc_query(`.empty-filter`).textContent).toBe(`No info matches "sub".`)
    await unmount(filtered)
    mount(InfoPaneCards, { target: document.body, props: { cards: [], empty_label: `info` } })
    expect(doc_query(`.empty-filter`).textContent).toBe(`No info.`)
  })

  test(`pages long lists, clamps after filtering and resets the page on a new filter`, () => {
    mount(InfoPaneCards, {
      target: document.body,
      props: {
        cards: Array.from({ length: 7 }, (_, idx) => card(idx)),
        filter_placeholder: `Filter cards`,
        empty_label: `cards`,
        page_size: 3,
      },
    })
    const [prev_btn, next_btn] = document.querySelectorAll<HTMLButtonElement>(`.pager button`)
    expect(titles()).toStrictEqual([`Card 0`, `Card 1`, `Card 2`])
    expect(doc_query(`.pager span`).textContent).toBe(`1-3 of 7`)
    expect(prev_btn.disabled).toBe(true)

    next_btn.click()
    flushSync()
    next_btn.click()
    flushSync()
    expect(titles()).toStrictEqual([`Card 4`, `Card 5`, `Card 6`]) // last page clamps to the end
    expect(doc_query(`.pager span`).textContent).toBe(`5-7 of 7`)
    expect(next_btn.disabled).toBe(true)

    // A filter narrows the list below a page and hides the pager
    const filter = doc_query<HTMLInputElement>(`input.info-filter`)
    set_input(filter, `Value 1`)
    flushSync()
    expect(titles()).toStrictEqual([`Card 1`]) // only `Value 1` matches; pager disappears
    expect(document.querySelector(`.pager`)).toBeNull()

    set_input(filter, ``)
    flushSync()
    expect(titles()).toStrictEqual([`Card 0`, `Card 1`, `Card 2`]) // new filter restarts at page 1
  })

  test(`card_attrs decorate cards and subtitles render`, () => {
    mount(InfoPaneCards, {
      target: document.body,
      props: {
        cards: [
          {
            ...card(0),
            subtitle: `sub`,
            key: `k0`,
            rows: [
              {
                label: `Force`,
                value: `Value 0`,
                tooltip: `Force vector: 1, 2, 3 <small>eV/&Aring;</small>`,
              },
            ],
          },
        ],
        empty_label: `cards`,
        card_attrs: (item: InfoPaneCard) => ({ class: `custom`, 'data-key': item.key }),
      },
    })
    const section = doc_query(`.info-card`)
    expect(section.classList.contains(`custom`)).toBe(true)
    expect(section.getAttribute(`data-key`)).toBe(`k0`)
    expect(doc_query(`.info-card h4 .subtitle`).textContent).toBe(`sub`)
    const value = doc_query(`.info-row span:nth-child(2)`)
    expect(value.textContent).toBe(`Value 0`)
    expect(value.getAttribute(`aria-label`)).toBe(`Value 0: Force vector: 1, 2, 3 eV/Å`)
    flushSync()
    value.dispatchEvent(new MouseEvent(`pointerenter`))
    flushSync()
    expect(doc_query(`.plot-tooltip`).textContent).toBe(`Force vector: 1, 2, 3 eV/Å`)
    expect(doc_query(`.plot-tooltip small`).textContent).toBe(`eV/Å`)
  })
})
