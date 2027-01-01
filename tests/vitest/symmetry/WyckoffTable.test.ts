import { colors } from '#lib/state.svelte.ts'
import type { WyckoffPos } from '#lib/symmetry/index.ts'
import WyckoffTable from '#lib/symmetry/WyckoffTable.svelte'
import type { MoyoWyckoffPosition } from '@spglib/moyo-wasm'
import { type ComponentProps, flushSync, mount, unmount } from 'svelte'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { doc_query } from '../setup.ts'

describe(`WyckoffTable`, () => {
  const mount_table = (
    wyckoff_positions: WyckoffPos[],
    extra: Partial<ComponentProps<typeof WyckoffTable>> = {},
  ) => mount(WyckoffTable, { target: document.body, props: { wyckoff_positions, ...extra } })

  test(`renders nothing without rows`, () => {
    mount_table([])
    expect(document.querySelector(`table`)).toBeNull()
  })

  test(`renders duplicate semantic rows without keyed-each crash`, () => {
    const row: WyckoffPos = { wyckoff: `1`, elem: `Ac`, abc: [0, 0, 0], site_indices: [0] }
    mount_table([row, { ...row }])
    expect(document.querySelectorAll(`tbody tr`)).toHaveLength(2)
  })

  // Unmounting under the pointer (the info pane closed with Esc, the table collapsed) fires no
  // mouseleave, so the hovered row's highlight used to stay on in the 3D scene
  test.each([
    [`hovered`, true, [[[0]], [null]]],
    [`not hovered`, false, []],
  ])(`unmounting while %s clears the parent's hover`, (_name, hovered, expected_calls) => {
    const on_sites_hover = vi.fn()
    const row: WyckoffPos = { wyckoff: `1a`, elem: `Ac`, abc: [0, 0, 0], site_indices: [0] }
    const table = mount_table([row], { on_sites_hover })
    if (hovered) doc_query(`tbody tr`).dispatchEvent(new MouseEvent(`mouseenter`))
    flushSync()
    void unmount(table)
    expect(on_sites_hover.mock.calls).toStrictEqual(expected_calls)
  })

  // Element badge text contrast: a translucent user override must composite against the
  // page backdrop (white in jsdom) instead of throwing mid-render (mid grey: black text)
  test.each([
    [`#000000`, `white`],
    [`rgba(0, 0, 0, 0.5)`, `black`],
    [`var(--elem-color)`, `currentcolor`],
  ])(`element color %s renders badge text %s`, (elem_color, text_color) => {
    const original_color = colors.element.Ac
    onTestFinished(() => {
      colors.element.Ac = original_color
    })
    colors.element.Ac = elem_color
    mount_table([{ wyckoff: `1a`, elem: `Ac`, abc: [0, 0, 0], site_indices: [0] }])
    expect(doc_query(`tbody td span`).style.color).toBe(text_color)
  })

  describe(`space-group Wyckoff database integration`, () => {
    const occupied: WyckoffPos[] = [
      { wyckoff: `1a`, elem: `Sr`, abc: [0, 0, 0], site_indices: [0] },
      { wyckoff: `3c`, elem: `O`, abc: [0, 0.5, 0.5], site_indices: [1, 2, 3] },
    ]

    const db_positions: MoyoWyckoffPosition[] = [
      { multiplicity: 1, letter: `a`, site_symmetry: `m-3m`, coordinates: `0,0,0` },
      { multiplicity: 1, letter: `b`, site_symmetry: `m-3m`, coordinates: `1/2,1/2,1/2` },
      { multiplicity: 3, letter: `c`, site_symmetry: `4/mmm`, coordinates: `0,1/2,1/2` },
      { multiplicity: 3, letter: `d`, site_symmetry: `4/mmm`, coordinates: `1/2,0,0` },
    ]

    const header_cells = () =>
      Array.from(document.querySelectorAll(`thead th`)).map((cell) => cell.textContent)
    const unoccupied_selector = `tbody tr[title^="Wyckoff position not occupied"]`

    test(`renders without ITA columns when no db_positions given`, () => {
      mount_table(occupied)
      expect(header_cells()).toStrictEqual([`Wyckoff`, `Element`, `Fractional Coords`])
      expect(document.querySelectorAll(`tbody tr`)).toHaveLength(2)
      expect(doc_query(`tbody tr td:nth-child(3)`).textContent).toBe(`(0, 0, 0)`)
    })

    test(`adds ITA coords + site symmetry columns from db_positions`, () => {
      mount_table(occupied, { db_positions })
      expect(header_cells()).toStrictEqual([
        `Wyckoff`,
        `Element`,
        `Fractional Coords`,
        `ITA Coords`,
        `Site Symm.`,
      ])
      const first_row = doc_query(`tbody tr`)
      expect(first_row.textContent).toContain(`(0,0,0)`)
      expect(first_row.textContent).toContain(`m-3m`)
      // occupied letters only — unoccupied hidden by default
      expect(document.querySelectorAll(`tbody tr`)).toHaveLength(2)
      expect(document.querySelectorAll(unoccupied_selector)).toHaveLength(0)
    })

    test(`show_unoccupied lists empty Wyckoff positions as muted non-interactive rows`, () => {
      mount_table(occupied, { db_positions, show_unoccupied: true })
      const unoccupied_rows = Array.from(document.querySelectorAll(unoccupied_selector))
      expect(unoccupied_rows.map((row) => row.textContent?.trim().slice(0, 2))).toStrictEqual([
        `1b`,
        `3d`,
      ])
      expect(unoccupied_rows[0].textContent).toContain(`(1/2,1/2,1/2)`)
      // occupied rows stay interactive, unoccupied rows are not
      expect(document.querySelectorAll(`tbody tr.wyckoff-row`)).toHaveLength(2)
      expect(unoccupied_rows[0].classList.contains(`wyckoff-row`)).toBe(false)
    })
  })
})
