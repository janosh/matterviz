import ConvexHullTooltip from '#lib/convex-hull/ConvexHullTooltip.svelte'
import type { PolymorphStats } from '#lib/convex-hull/helpers.ts'
import type { PhaseData } from '#lib/convex-hull/types.ts'
import { type ComponentProps, mount } from 'svelte'
import { describe, expect, test } from 'vite-plus/test'
import { doc_query, expect_tooltip_paint } from '../setup.ts'

const mock_entry = (overrides: Partial<PhaseData> = {}): PhaseData => ({
  composition: { Fe: 1, O: 1 },
  energy: -10,
  e_form_per_atom: -0.5,
  e_above_hull: 0.1,
  ...overrides,
})

const mount_tooltip = (props: Partial<ComponentProps<typeof ConvexHullTooltip>> = {}) =>
  mount(ConvexHullTooltip, { target: document.body, props: { entry: mock_entry(), ...props } })

describe(`ConvexHullTooltip`, () => {
  test.each([
    [0.123, -0.567, [`Eabove hull: 0.123`, `Eform: −0.567`]],
    [0, 0, [`Eabove hull: 0`, `Eform: 0`]],
    [undefined, -0.5, [`Eform: −0.5`]],
    [0.1, undefined, [`Eabove hull: 0.1`]],
    [null, null, []],
  ] as const)(
    `shows only defined energies (E_hull=%s, E_form=%s)`,
    (e_above_hull, e_form_per_atom, expected) => {
      // JSON can supply explicit nulls for missing energies.
      const entry = mock_entry({ composition: { Fe: 1 } })
      Object.assign(entry, { e_above_hull, e_form_per_atom })
      mount_tooltip({ entry })
      const rows = document.querySelectorAll(`.tooltip-content > div + div`)
      expect(Array.from(rows, (row) => row.textContent?.trim())).toStrictEqual(
        expected.map((label) => `${label} eV/atom`),
      )
      for (const row of rows) expect(row.querySelector(`small`)?.textContent).toBe(`eV/atom`)
    },
  )

  test.each<[string | undefined, Record<string, number>, string[], Partial<PhaseData>?]>([
    [`mp-12345`, { Fe: 1, O: 2 }, [`mp-12345`, `Fe O2`]],
    [undefined, { Li: 2, O: 1 }, [`Li2 O`]],
    [undefined, { Fe: 1 }, [`Fe`]],
    [`mp-13`, { Fe: 1 }, [`mp-13 (Iron)`]],
    [`mp-13`, { O: 0, Fe: 1 }, [`mp-13 (Iron)`]],
    [`mp-14`, { O: 2, Fe: 1 }, [`mp-14`, `Fe O2`]],
    // open elements are named, and pseudo-components go by the entry's own label
    [`mp-15`, { Li: 1 }, [`mp-15`, `Li2 O`], { full_composition: { Li: 2, O: 1 } }],
    [`mp-16`, { Li2O: 1 }, [`mp-16`, `Li2O`]],
    [`mp-17`, { Li2O: 1, Fe: 2 }, [`mp-17`, `LiFeO2`], { reduced_formula: `LiFeO2` }],
  ])(`identifies %s with composition %o`, (entry_id, composition, expected, overrides) => {
    mount_tooltip({ entry: mock_entry({ entry_id, composition, ...overrides }) })
    const headings = document.querySelectorAll(`.tooltip-content strong`)
    expect(Array.from(headings, (node) => node.textContent?.trim())).toStrictEqual(expected)
  })

  describe(`magnetic properties`, () => {
    test.each([
      [`FM`, `Magnetic: FM`, `Ferromagnetic`],
      [`antiferromagnetic`, `Magnetic: AFM`, `Antiferromagnetic`],
    ])(`shows normalized ordering for %s`, (magnetic_ordering, expected, label) => {
      mount_tooltip({ entry: mock_entry({ magnetic_ordering }) })
      expect(document.body.textContent).toContain(expected)
      expect(document.querySelector(`[title="${label}"]`)).not.toBeNull()
    })

    // entries without magnetic fields or with unrecognized orderings get no line
    test.each([mock_entry(), mock_entry({ magnetic_ordering: `Unknown` })])(
      `omits magnetic line for %o`,
      (entry) => {
        mount_tooltip({ entry })
        expect(document.body.textContent).not.toContain(`Magnetic:`)
      },
    )
  })

  // the badge is a chip in the highlight colour with contrasted text: as plain text in that
  // colour it vanished on a tooltip painted in a similar point colour (#ff4444 on #E69F00)
  test(`highlight badge renders only with a highlight_style`, () => {
    mount_tooltip()
    expect(document.querySelector(`.highlight-badge`)).toBeNull()
    document.body.innerHTML = ``
    mount_tooltip({ highlight_style: { color: `#00ff00` } })
    expect(doc_query(`.highlight-badge`).textContent).toContain(`★ Highlighted`)
    expect_tooltip_paint(doc_query(`.highlight-badge`), `#00ff00`)
  })

  const fe_o_fractions = `Fractional: Fe<sub>0.33</sub> O<sub>0.67</sub>`
  test.each([
    [{ Fe: 1, O: 2 }, fe_o_fractions],
    [{ Li: 1, Fe: 1 }, `Fractional: Li<sub>0.5</sub> Fe<sub>0.5</sub>`],
    [{ Fe: 1, O: 2, Li: 0 }, fe_o_fractions],
    [{ Fe: 1, O: 2, Li: -1 }, fe_o_fractions],
    [{ Fe: 1 }, undefined],
    [{ Fe: 1 }, fe_o_fractions, { Fe: 1, O: 2 }], // O open: off the hull's axes, in the formula
  ] as const)(
    `shows fractional subscripts for positive amounts in %o`,
    (composition, expected, full_composition?: Record<string, number>) => {
      mount_tooltip({ entry: mock_entry({ composition, full_composition }) })
      const rows = document.querySelectorAll(`.tooltip-content > div`)
      const row = [...rows].find((node) => node.textContent?.includes(`Fractional:`))
      expect(row?.innerHTML.replaceAll(/<!--.*?-->/g, ``).trim()).toBe(expected)
    },
  )

  describe(`polymorph stats`, () => {
    const make_stats = (entry_id: string, stats: PolymorphStats) =>
      new Map([[entry_id, stats]])

    // zero counts are omitted: no `=0`, and no arrows at all when there are no polymorphs
    // oxfmt-ignore
    test.each([
      { stats: { total: 5, higher: 2, lower: 1, equal: 2 }, shown: [`↑2`, `↓1`, `=2`], hidden: [] },
      { stats: { total: 3, higher: 2, lower: 1, equal: 0 }, shown: [`↑2`, `↓1`], hidden: [`=0`] },
      { stats: { total: 0, higher: 0, lower: 0, equal: 0 }, shown: [], hidden: [`↑`, `↓`] },
    ])(`renders $stats as $shown`, ({ stats, shown, hidden }) => {
      mount_tooltip({
        entry: mock_entry({ entry_id: `mp-123` }),
        polymorph_stats_map: make_stats(`mp-123`, stats),
      })
      const text = document.body.textContent ?? ``
      expect(text).toContain(`Polymorphs:`)
      for (const part of shown) expect(text).toContain(part)
      for (const part of hidden) expect(text).not.toContain(part)
      if (stats.higher) {
        for (const title of [`${stats.higher} higher`, `${stats.lower} lower`])
          expect(document.querySelector(`[title="${title} in energy"]`)).not.toBeNull()
      }
    })

    test.each([
      { desc: `no stats_map`, stats_map: undefined },
      {
        desc: `entry not in map`,
        stats_map: make_stats(`mp-other`, { total: 5, higher: 2, lower: 1, equal: 2 }),
      },
    ])(`hides section when $desc`, ({ stats_map }) => {
      mount_tooltip({
        entry: mock_entry({ entry_id: `mp-123` }),
        polymorph_stats_map: stats_map,
      })
      expect(document.body.textContent).not.toContain(`Polymorphs:`)
    })
  })

  describe(`custom tooltip config`, () => {
    // strings render as (sanitized) HTML, functions receive the entry
    test.each([
      [`prefix`, `<em>Custom</em>`, `<em>Custom</em>`],
      [`suffix`, `<strong>Custom</strong>`, `<strong>Custom</strong>`],
      [`prefix`, (entry: PhaseData) => `ID: ${entry.entry_id}`, `ID: mp-999`],
      [`suffix`, (entry: PhaseData) => `E: ${entry.e_above_hull}`, `E: 0.1`],
    ] as const)(`renders %s from %s`, (key, value, expected) => {
      mount_tooltip({ entry: mock_entry({ entry_id: `mp-999` }), tooltip: { [key]: value } })
      expect(doc_query(`.tooltip-${key}`).innerHTML).toBe(expected)
    })

    test(`prefix appears before content, suffix after`, () => {
      mount_tooltip({ tooltip: { prefix: `PREFIX`, suffix: `SUFFIX` } })
      expect(document.body.textContent).toMatch(/PREFIX.*above hull.*SUFFIX/s)
    })
  })
})
