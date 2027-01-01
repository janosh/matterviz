import ConvexHullStats from '#lib/convex-hull/ConvexHullStats.svelte'
import ConvexHullInfoPane from '#lib/convex-hull/ConvexHullInfoPane.svelte'
import { stability_comparison_card } from '#lib/convex-hull/helpers.ts'
import type { ConvexHullEntry, PhaseStats } from '#lib/convex-hull/types.ts'
import { flushSync, mount, type ComponentProps } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import {
  click_export,
  doc_query,
  limit_math_spread,
  mock_object_url,
  set_select,
} from '../setup.ts'

const mock_stats = (overrides: Partial<PhaseStats> = {}): PhaseStats => ({
  total: 100,
  unary: 3,
  binary: 20,
  ternary: 50,
  quaternary: 27,
  quinary_plus: 0,
  stable: 15,
  unstable: 85,
  unknown_stability: 0,
  elements: 4,
  chemical_system: `Li-Fe-P-O`,
  e_form_range: { min: -2.5, max: 0.5, avg: -0.8 },
  hull_distance: { max: 0.4, avg: 0.12 },
  max_arity: 4,
  ...overrides,
})

const mock_entry = (overrides: Partial<ConvexHullEntry> = {}): ConvexHullEntry => ({
  composition: { Li: 1, Fe: 1, P: 1, O: 4 },
  energy: -50,
  e_form_per_atom: -0.5,
  e_above_hull: 0.1,
  is_stable: false,
  is_element: false,
  x: 0.25,
  y: 0.25,
  z: 0.25,
  ...overrides,
})

type Props = Omit<ComponentProps<typeof ConvexHullStats>, `model`> & {
  phase_stats: PhaseStats | null
  stable_entries: ConvexHullEntry[]
  unstable_entries: ConvexHullEntry[]
}
const mount_stats = ({
  phase_stats = mock_stats(),
  stable_entries = [],
  unstable_entries = [],
  ...props
}: Partial<Props> = {}) =>
  mount(ConvexHullStats, {
    target: document.body,
    props: {
      model: {
        phase_stats,
        entries: [
          ...stable_entries.map((entry) => ({ ...entry, is_stable: true })),
          ...unstable_entries.map((entry) => ({ ...entry, is_stable: false })),
        ],
      },
      ...props,
    },
  })

// Shared helpers
const switch_to_table = () => {
  ;(document.querySelectorAll(`.view-toggle button`)[1] as HTMLElement).click()
  flushSync()
}
const mount_stats_table = (props: Partial<Props> = {}) => {
  mount_stats(props)
  switch_to_table()
}
const get_headers = () =>
  Array.from(document.querySelectorAll(`th`)).map((header_cell) =>
    header_cell.textContent?.trim(),
  )
const first_formula_cell = () =>
  document.querySelector(`tbody tr td:nth-child(${get_headers().indexOf(`Formula`) + 1})`)
const normalize_text = (text: string): string => text.replaceAll(/\s+/g, ` `).trim()
const get_table_filter_select = (label_text: string): HTMLSelectElement | null =>
  [...document.querySelectorAll(`.table-filters label`)]
    .find((label) => label.textContent?.includes(label_text))
    ?.querySelector(`select`) ?? null
const mount_table_with_single_entry = (
  entry_overrides: Partial<ConvexHullEntry>,
  prop_overrides: Partial<Props> = {},
) => {
  mount_stats_table({
    stable_entries: [mock_entry({ reduced_formula: `Fe`, ...entry_overrides })],
    ...prop_overrides,
  })
}

describe(`ConvexHullStats`, () => {
  test(`renders the chemical system, stability and energy stats`, () => {
    mount_stats({
      phase_stats: mock_stats({
        total: 150,
        stable: 25,
        unstable: 120,
        unknown_stability: 5,
        e_form_range: { min: -2.567, max: 0.123, avg: -1.234 },
        hull_distance: { max: 0.456, avg: 0.089 },
      }),
    })
    const text = normalize_text(document.body.textContent ?? ``)
    for (const snippet of [
      `Total entries in Li-Fe-P-O 150`,
      `Stable phases 25 (16.7%)`,
      `Unstable phases 120 (80%)`,
      `Unknown stability 5 (3.3%)`,
      `Binary phases 20 (13.3%)`,
      `Min / avg / max (eV/atom) −2.567 / −1.234 / 0.123`,
      `Max / avg (eV/atom) 0.456 / 0.089`,
    ])
      expect(text).toContain(snippet)
  })

  // arity rows show when their count is non-zero or they fit the system's max arity
  // oxfmt-ignore
  test.each([
    { max_arity: 4, shown: [`Unary`, `Binary`, `Ternary`, `Quaternary`], hidden: [`Quinary+`] },
    { max_arity: 2, ternary: 0, quaternary: 0, shown: [`Binary`], hidden: [`Ternary`, `Quaternary`] },
    { max_arity: 3, ternary: 10, quaternary: 0, shown: [`Ternary`], hidden: [`Quaternary`] },
    { max_arity: 4, quinary_plus: 5, shown: [`Quinary+`], hidden: [] },
  ])(`max_arity=$max_arity shows $shown phase rows`, ({ shown, hidden, ...overrides }) => {
    mount_stats({ phase_stats: mock_stats(overrides) })
    const text = document.body.textContent ?? ``
    for (const type of shown) expect(text).toContain(`${type} phases`)
    for (const type of hidden) expect(text).not.toContain(`${type} phases`)
  })

  test(`renders flat stat sections without card chrome or copy controls`, () => {
    mount_stats()
    expect(document.querySelector(`.copy-button`)).toBeNull()
    expect(
      Array.from(document.querySelectorAll(`.info-card, .subsystem-coverage`), (element) =>
        element.textContent?.trim(),
      ),
    ).toStrictEqual([
      expect.stringContaining(`Total entries in Li-Fe-P-O`),
      expect.stringContaining(`Binary subsystem coverage`),
      expect.stringContaining(`Stability`),
      expect.stringContaining(`Eform distribution`),
      expect.stringContaining(`Eabove hull distribution`),
    ])
  })

  // oxfmt-ignore
  test.each([
    {
      comparison: { counts: { TP: 3, FP: 1, FN: 2, TN: 4 }, n_unscored: 0, precision: 0.75, recall: 0.6, f1: 2 / 3, accuracy: 0.7 },
      options: undefined,
      shown: [`Stability vs reference`, `TP / FP / FN / TN 3 / 1 / 2 / 4`, `Precision 0.750`, `Recall 0.600`, `F1 0.667`, `Accuracy 0.700`],
      hidden: [`Unscored`],
    },
    {
      comparison: { counts: { TP: 0, FP: 0, FN: 0, TN: 5 }, n_unscored: 7, precision: NaN, recall: NaN, f1: NaN, accuracy: 1 },
      options: { labels: { title: `PBE vs r2SCAN`, counts: `Hits`, precision: `Prec`, recall: `Rec`, f1: `F-score`, accuracy: `Acc`, unscored: `Missing` } },
      shown: [`PBE vs r2SCAN`, `Hits 0 / 0 / 0 / 5`, `Prec –`, `Rec –`, `F-score –`, `Acc 1.000`, `Missing 7`],
      hidden: [`Stability vs`, `Precision`, `Unscored`],
    },
    {
      comparison: { counts: { TP: 1, FP: 1, FN: 0, TN: 0 }, n_unscored: 0, precision: 0.5, recall: 1, f1: 2 / 3, accuracy: 0.5 },
      // partial labels keep the other defaults; format replaces every metric's number format
      options: { labels: { title: `Model A vs Model B` }, format: (val: number) => `${Math.round(val * 100)}%` },
      shown: [`Model A vs Model B`, `TP / FP / FN / TN 1 / 1 / 0 / 0`, `Precision 50%`, `Recall 100%`, `F1 67%`, `Accuracy 50%`],
      hidden: [`Stability vs`, `Precision 0.500`],
    },
  ])(`stability_comparison_card in cards shows $shown`, ({ comparison, options, shown, hidden }) => {
    const card = stability_comparison_card({ classes: new Map(), ...comparison }, options)
    mount_stats({ cards: [card] })
    const text = normalize_text(document.body.textContent ?? ``)
    for (const snippet of shown) expect(text).toContain(snippet)
    for (const snippet of hidden) expect(text).not.toContain(snippet)
  })

  // One histogram per energy distribution with finite data: E_form and E_above_hull;
  // NaN/Infinity are dropped, and an absolute energy_per_atom is NOT a formation energy
  // oxfmt-ignore
  test.each([
    { desc: `E_form and E_hull`, entries: [{}], n_histograms: 2 },
    { desc: `energy_per_atom only (not a formation energy → E_hull histogram alone)`,
      entries: [{ e_form_per_atom: undefined, energy_per_atom: -0.3, e_above_hull: 0.1 }],
      n_histograms: 1 },
    { desc: `missing energies (E_hull only)`,
      entries: [{ e_form_per_atom: undefined, energy_per_atom: undefined }], n_histograms: 1 },
    { desc: `non-finite energies`,
      entries: [{ e_form_per_atom: NaN, e_above_hull: Infinity },
        { e_form_per_atom: Infinity, e_above_hull: NaN }], n_histograms: 0 },
  ] as { desc: string; entries: Partial<ConvexHullEntry>[]; n_histograms: number }[])(
    `renders $n_histograms histogram(s) for entries with $desc`,
    ({ entries, n_histograms }) => {
      mount_stats({ stable_entries: entries.map(mock_entry) })
      expect(document.querySelectorAll(`.histogram`)).toHaveLength(n_histograms)
    },
  )

  test(`zero totals does not produce NaN in percentages`, () => {
    mount_stats({ phase_stats: mock_stats({ total: 0, stable: 0, unstable: 0 }) })
    expect(document.body.textContent).not.toContain(`NaN`)
  })

  // A closed pane stays mounted but hidden; its stats rebuilt the entry table on every
  // points-threshold step of a slider drag nobody could see
  test.each([false, true])(`hull info pane mounts its stats only while open=%s`, (open) => {
    mount(ConvexHullInfoPane, {
      target: document.body,
      props: {
        phase_stats: mock_stats(),
        stable_entries: [mock_entry({ is_stable: true, e_above_hull: 0 })],
        unstable_entries: [mock_entry()],
        max_hull_dist_show_phases: 0.1,
        max_hull_dist_show_labels: 0.1,
        label_threshold: 50,
        pane_open: open,
      },
    })
    flushSync()
    expect(document.querySelectorAll(`.convex-hull-stats`)).toHaveLength(open ? 1 : 0)
    // clip, not hidden: a scroll container's min height is 0, so the pane's height-capped grid
    // squeezed the stats (and their entry table) to a one-row sliver
    if (open) expect(doc_query(`.convex-hull-stats`).style.overflow).toBe(`clip`)
  })

  test(`passes through HTML attributes`, () => {
    mount_stats({ class: `custom-class`, style: `background: red;` })
    const container = doc_query(`.convex-hull-stats`)
    expect(container.classList.contains(`custom-class`)).toBe(true)
    expect(container.getAttribute(`style`)).toContain(`background: red`)
  })

  describe(`table view mode`, () => {
    const table_entry = (
      reduced_formula: string,
      composition: Record<string, number>,
      [e_above_hull, e_form_per_atom]: [number, number],
      extra: Partial<ConvexHullEntry> = {},
    ) => mock_entry({ reduced_formula, composition, e_above_hull, e_form_per_atom, ...extra })
    const stable = [
      table_entry(`Fe2O3`, { Fe: 2, O: 3 }, [0, -1.5], { is_stable: true }),
      table_entry(`Li`, { Li: 1 }, [0, 0], { is_stable: true, is_element: true }),
    ]
    const unstable = [
      table_entry(`LiFeO2`, { Li: 1, Fe: 1, O: 2 }, [0.15, -0.8]),
      table_entry(`Li2O`, { Li: 2, O: 1 }, [0.05, -1.2]),
    ]

    test(`view toggle keeps both panels mounted while switching visibility`, () => {
      mount_stats({ stable_entries: stable, unstable_entries: unstable })
      expect(document.querySelector(`.info-row`)).toBeInstanceOf(HTMLElement)
      expect(document.querySelector(`.table-container`)).toBeInstanceOf(HTMLElement)
      const buttons = [...document.querySelectorAll<HTMLButtonElement>(`.view-toggle button`)]
      const panels = document.querySelectorAll(`.view-panel`)
      expect(buttons.map((btn) => btn.textContent?.trim())).toStrictEqual([`Stats`, `Table`])
      expect(panels).toHaveLength(2)
      const expect_visible_panel = (active_idx: number) =>
        panels.forEach((panel, idx) => {
          const hidden = idx !== active_idx
          expect(panel.isConnected).toBe(true)
          expect(buttons[idx].getAttribute(`aria-pressed`)).toBe(String(!hidden))
          expect(panel.getAttribute(`aria-hidden`)).toBe(String(hidden))
          expect(panel.hasAttribute(`inert`)).toBe(hidden)
          expect(getComputedStyle(panel).visibility === `hidden`).toBe(hidden)
        })
      expect_visible_panel(0)
      for (const idx of [1, 0]) {
        buttons[idx].click()
        flushSync()
        expect_visible_panel(idx)
      }
    })

    test(`table lists every visible entry: numbered rows, subscripted formulas, bold stable ones`, () => {
      // a synthetic corner only closes the hull, so the table leaves it out
      const corner = mock_entry({ composition: { O: 1 }, is_synthetic: true })
      mount_stats_table({ stable_entries: [...stable, corner], unstable_entries: unstable })
      const rows = Array.from(document.querySelectorAll(`tbody tr`))
      expect(rows).toHaveLength(4)
      expect(doc_query(`.filter-count`).textContent?.trim()).toBe(`4 entries`)
      const headers = get_headers()
      expect(headers).toStrictEqual(expect.arrayContaining([`#`, `Formula`]))
      expect(headers.length).toBeGreaterThanOrEqual(6)
      // Row numbers start at 1
      const cells_in = (header: string) =>
        rows.map((row) => row.querySelectorAll(`td`)[headers.indexOf(header)])
      expect(cells_in(`#`)[0].textContent?.trim()).toBe(`1`)
      const formula_cells = cells_in(`Formula`)
      const formula_texts = formula_cells.map((cell) => normalize_text(cell.textContent ?? ``))
      for (const pattern of [/^Li$/, /Fe.*O.*3/, /Li.*Fe.*O.*2/, /Li.*2.*O/])
        expect(formula_texts.some((formula) => pattern.test(formula))).toBe(true)
      // Stoichiometry renders as <sub>, the two stable formulas are bold
      expect(formula_cells.some((cell) => cell.innerHTML.includes(`<sub>`))).toBe(true)
      const bold_cells = formula_cells.filter((cell) => cell.innerHTML.includes(`<strong>`))
      expect(bold_cells).toHaveLength(2)
    })

    test.each([
      {
        hidden: `stability group`,
        props: {
          stable_entries: stable,
          unstable_entries: [mock_entry({ composition: { Zr: 1 }, entry_id: `id-zr` })],
          show_unstable: false,
        },
        kept: [],
        dropped: [`id-zr`],
      },
      {
        hidden: `magnetic ordering`, // entries without an ordering are unaffected
        props: {
          stable_entries: [
            mock_entry({ magnetic_ordering: `FM`, entry_id: `id-fm`, reduced_formula: `FeO` }),
            // oxfmt-ignore
            mock_entry({ magnetic_ordering: `AFM`, entry_id: `id-afm`, reduced_formula: `Fe2O3` }),
          ],
          unstable_entries: [mock_entry({ entry_id: `id-plain`, reduced_formula: `Fe3O4` })],
          hidden_categories: [`FM`],
        },
        kept: [`id-afm`, `id-plain`],
        dropped: [`id-fm`],
      },
    ])(`table excludes entries of a hidden $hidden`, ({ props, kept, dropped }) => {
      mount_stats_table(props)
      expect(document.querySelectorAll(`tbody tr`)).toHaveLength(2)
      expect(doc_query(`.filter-count`).textContent).toContain(`2 entries`)
      const table_text = doc_query(`tbody`).textContent ?? ``
      for (const id of kept) expect(table_text).toContain(id)
      for (const id of dropped) expect(table_text).not.toContain(id)
    })

    // Optional columns only render when some entry carries the field. Cells render once: an
    // absolute energy is not repeated in the E_form column (mislabelled as a formation energy)
    test.each([
      {
        header: `raw`,
        entry: { energy_per_atom: -5.2, e_form_per_atom: undefined },
        cell: `−5.2`,
      },
      { header: `raw`, entry: { energy_per_atom: undefined }, cell: null },
      { header: `ID`, entry: { entry_id: `mp-1234` }, cell: `mp-1234` },
      { header: `ID`, entry: { entry_id: undefined }, cell: null },
    ] as { header: string; entry: Partial<ConvexHullEntry>; cell: string | null }[])(
      `$header column for $entry → $cell`,
      ({ header, entry, cell }) => {
        mount_table_with_single_entry({ reduced_formula: `LiFeO2`, ...entry })
        expect(get_headers().some((text) => text?.includes(header))).toBe(cell !== null)
        if (cell) expect(doc_query(`tbody`).textContent?.split(cell)).toHaveLength(2)
      },
    )

    test(`composition fallback when reduced_formula missing`, () => {
      const no_names = { reduced_formula: undefined, name: undefined }
      mount_table_with_single_entry({ composition: { Ca: 1, Ti: 1, O: 3 }, ...no_names })
      expect(first_formula_cell()?.innerHTML.replaceAll(/\s+/g, ` `)).toContain(
        `Ca Ti O<sub>3</sub>`,
      )
    })

    test.each([
      `Fe<sub>2</sub>O<sub>3</sub>`,
      `Fe&amp;lt;sub&amp;gt;2&amp;lt;/sub&amp;gt;O&amp;lt;sub&amp;gt;3&amp;lt;/sub&amp;gt;`,
    ])(`preserves stoichiometry in marked-up formula %s`, (reduced_formula) => {
      mount_table_with_single_entry({ composition: { Fe: 2, O: 3 }, reduced_formula })
      expect(normalize_text(first_formula_cell()?.textContent ?? ``)).toMatch(
        /Fe.*2.*O.*3|O.*3.*Fe.*2/,
      )
    })

    test(`on_entry_click receives the clicked row's entry after sorting reorders rows`, () => {
      const clicked: ConvexHullEntry[] = []
      mount_stats_table({
        unstable_entries: unstable, // LiFeO2 (0.15) before Li2O (0.05) in the input
        on_entry_click: (entry: ConvexHullEntry) => clicked.push(entry),
      })
      doc_query(`tbody tr`).click() // first row under the default E_hull ascending sort
      flushSync()
      expect(clicked.map((entry) => entry.reduced_formula)).toStrictEqual([`Li2O`])
    })
  })

  test(`side-by-side layout renders both stats and table at once`, () => {
    mount_stats({
      stable_entries: [mock_entry({ reduced_formula: `Fe` })],
      layout: `side-by-side`,
    })
    // Both should be visible at once (no toggle)
    for (const sel of [`.info-row`, `.table-container`, `.side-by-side`])
      expect(document.querySelector(sel)).toBeInstanceOf(HTMLElement)
    // No toggle buttons in side-by-side
    expect(document.querySelector(`.view-toggle`)).toBeNull()
  })

  describe(`min N_el filter`, () => {
    const binary = mock_entry({ composition: { Fe: 1, O: 1 }, reduced_formula: `FeO` })

    test(`Min N_el dropdown visible for ternary+ systems, hidden for binary-only`, () => {
      const ternary = mock_entry({
        composition: { Li: 1, Fe: 1, O: 2 },
        reduced_formula: `LiFeO2`,
      })
      mount_stats_table({ stable_entries: [ternary, binary] })
      expect(get_table_filter_select(`Min N`)).toBeInstanceOf(HTMLElement)
      // unique compositions → no Polymorphs dropdown even though the filter bar renders
      expect(get_table_filter_select(`Polymorphs`)).toBeNull()

      document.body.innerHTML = ``
      mount_stats_table({ stable_entries: [binary] })
      // With only binary entries, max_n_el ≤ 2 so no min N_el filter shown
      expect(get_table_filter_select(`Min N`)).toBeNull()
      // Export controls (HeatmapTable built-in) should still be available without filters
      const export_toggle = document.querySelector(`.table-container button.export-toggle`)
      expect(export_toggle).toBeInstanceOf(HTMLElement)
    })

    test(`filtering rebuilds row objects but keeps the rendered rows mounted`, () => {
      const ternary = mock_entry({ composition: { Li: 1, Fe: 1, O: 2 } })
      const unary = mock_entry({ composition: { Fe: 1 }, is_element: true })
      mount_stats_table({ stable_entries: [ternary, binary, unary] })
      const rows_before = new Set(document.querySelectorAll(`tbody tr`))
      expect(rows_before.size).toBe(3)
      const min_n_select = get_table_filter_select(`Min N`)
      if (!min_n_select) throw new Error(`Min N_el select not rendered`)
      set_select(min_n_select, `2`)
      const rows_after = [...document.querySelectorAll(`tbody tr`)]
      expect(rows_after).toHaveLength(2)
      for (const row of rows_after) expect(rows_before.has(row)).toBe(true)
    })

    // Math.max(1, ...arities) threw RangeError past ~125k entries in a browser tab
    test(`dropdown options span the max arity of entries past the spread argument limit`, () => {
      limit_math_spread(1000)
      const binaries = Array.from({ length: 2000 }, () => binary)
      mount_stats_table({ stable_entries: [...binaries, mock_entry()] })
      const options = get_table_filter_select(`Min N`)?.options ?? []
      expect(Array.from(options, (opt) => opt.value)).toStrictEqual([`1`, `2`, `3`, `4`])
    })
  })

  describe(`table export`, () => {
    const export_props = {
      phase_stats: mock_stats({ chemical_system: `Li-Fe-P-O` }),
      stable_entries: [mock_entry({ entry_id: `mp-123`, reduced_formula: `Fe` })],
    }

    test.each([
      { format: `CSV`, ext: `csv`, mime_type: `text/csv;charset=utf-8` },
      { format: `JSON`, ext: `json`, mime_type: `application/json` },
    ])(`exports $format via the export pane`, async ({ format, ext, mime_type }) => {
      const { create, revoke } = mock_object_url()
      let downloaded_as = ``
      // download() clicks a detached anchor; capture filename from the click target
      const anchor_click = vi
        .spyOn(HTMLAnchorElement.prototype, `click`)
        .mockImplementation(function (this: HTMLAnchorElement) {
          downloaded_as = this.download
        })
      mount_stats_table(export_props)
      const offered = await click_export(format, doc_query(`.table-container`))
      // the table as an image, then its rows as data
      expect(offered).toStrictEqual([
        `PNG`,
        `WebP`,
        `JPEG`,
        `SVG`,
        `CSV`,
        `TSV`,
        `JSON`,
        `Markdown`,
        `LaTeX`,
      ])
      await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
      expect((create.mock.calls[0][0] as Blob).type).toBe(mime_type)
      expect(anchor_click).toHaveBeenCalledTimes(1)
      // download() revokes the URL in a setTimeout(0) after the click
      await vi.waitFor(() => expect(revoke).toHaveBeenCalled())
      expect(revoke).toHaveBeenCalledExactlyOnceWith(`blob:test-url`)
      expect(downloaded_as).toBe(`li-fe-p-o.${ext}`)
    })
  })

  describe(`highlighted_entry_id`, () => {
    const make_entry_with_id = (entry_id: string, data?: Record<string, unknown>) =>
      mock_entry({
        entry_id,
        reduced_formula: `LiFeO2`,
        data: data as Record<string, unknown>,
      })

    // happy-dom can't parse `color-mix()` CSS, so Svelte's `style={row.style}`
    // compiles to `element.style.cssText = value` which silently fails.
    // We detect highlighted rows by the style attribute being present (even if empty)
    // vs absent for non-highlighted rows.
    const get_rows_with_style = () =>
      Array.from(document.querySelectorAll(`tbody tr`)).filter(
        (row) => row.hasAttribute(`style`) && row.getAttribute(`style`) !== `null`,
      )

    test.each([
      {
        desc: `entry_id`,
        entries: () => [make_entry_with_id(`mp-123`), make_entry_with_id(`mp-456`)],
        highlight_id: `mp-123`,
        expected_text: `mp-123`,
      },
      {
        desc: `data.mat_id`,
        entries: () => [
          make_entry_with_id(`entry-1`, { mat_id: `mp-999` }),
          make_entry_with_id(`entry-2`),
        ],
        highlight_id: `mp-999`,
        expected_text: `entry-1`,
      },
      {
        desc: `data.structure_id`,
        entries: () => [make_entry_with_id(`entry-A`, { structure_id: `struct-42` })],
        highlight_id: `struct-42`,
        expected_text: `entry-A`,
      },
      { desc: `no ID`, entries: () => [make_entry_with_id(`mp-1`)], expected_text: null },
      {
        desc: `a nonexistent ID`,
        entries: () => [make_entry_with_id(`mp-1`)],
        highlight_id: `nonexistent`,
        expected_text: null,
      },
    ])(`highlighted row for $desc`, ({ entries, highlight_id, expected_text }) => {
      mount_stats_table({ stable_entries: entries(), highlighted_entry_id: highlight_id })
      const styled = get_rows_with_style()
      expect(styled.map((row) => row.textContent)).toStrictEqual(
        expected_text ? [expect.stringContaining(expected_text)] : [],
      )
    })
  })

  // Fe2O3 x2 (polymorphs) + Li2O x1 (unique)
  const polymorph_entries = [
    mock_entry({ composition: { Fe: 2, O: 3 }, reduced_formula: `Fe2O3-a`, entry_id: `a` }),
    mock_entry({ composition: { Fe: 2, O: 3 }, reduced_formula: `Fe2O3-b`, entry_id: `b` }),
    mock_entry({ composition: { Li: 2, O: 1 }, reduced_formula: `Li2O`, entry_id: `c` }),
  ]

  const get_poly_values = () => {
    const poly_idx = get_headers().indexOf(`Poly`)
    return Array.from(document.querySelectorAll(`tbody tr`)).map(
      (row) => row.querySelectorAll(`td`)[poly_idx]?.textContent?.trim() ?? ``,
    )
  }

  const formulas_and_atoms = () => {
    const columns = [`Formula`, `Natoms`].map((header) => get_headers().indexOf(header))
    return Array.from(document.querySelectorAll(`tbody tr`), (row) =>
      columns.map((idx) => row.querySelectorAll(`td`)[idx]?.textContent?.trim()).join(`: `),
    )
  }

  // open-element entries (LiCoO2, LiCoO3 both at LiCo on an O-open hull) group and show by
  // their full composition
  test(`Poly column counts polymorphs per reduced formula (Fe4O6 groups with Fe2O3), 1 for unique`, () => {
    const fe4o6 = mock_entry({ composition: { Fe: 4, O: 6 }, reduced_formula: `Fe4O6` })
    const open = [2, 3].map((n_oxygen) =>
      mock_entry({
        composition: { Li: 1, Co: 1 },
        full_composition: { Li: 1, Co: 1, O: n_oxygen },
      }),
    )
    mount_stats_table({ stable_entries: [...polymorph_entries, fe4o6, ...open] })
    expect(get_headers()).toContain(`Poly`)
    expect(get_poly_values().toSorted()).toStrictEqual([`1`, `1`, `1`, `3`, `3`, `3`])
    expect(formulas_and_atoms()).toStrictEqual(
      expect.arrayContaining([`Li Co O2: 4`, `Li Co O3: 5`]),
    )
  })

  // pseudo-component keys are no elements: blank formulas made every entry one polymorph group
  test(`entries of a pseudo-component hull go by their own formula`, () => {
    const pseudo = (composition: Record<string, number>, reduced_formula: string) =>
      mock_entry({ composition, reduced_formula })
    mount_stats_table({
      stable_entries: [
        pseudo({ Li2O: 1 }, `Li2O`),
        pseudo({ Fe2O3: 1 }, `Fe2O3`),
        pseudo({ Li2O: 1, Fe2O3: 1 }, `LiFeO2`),
      ],
    })
    expect(get_headers()).not.toContain(`Poly`)
    expect(formulas_and_atoms()).toStrictEqual([`Li2O: 1`, `Fe2O3: 1`, `LiFeO2: 2`])
  })

  describe(`entry_href prop`, () => {
    test(`renders ID as link when entry_href returns a URL, passes entry to callback`, () => {
      const received_entries: ConvexHullEntry[] = []
      const entry_href = (entry: ConvexHullEntry) => {
        received_entries.push(entry)
        return `/materials/${entry.entry_id}`
      }
      mount_table_with_single_entry({ entry_id: `mp-123` }, { entry_href })
      // Callback received the correct entry
      expect(received_entries.length).toBeGreaterThanOrEqual(1)
      expect(received_entries[0].entry_id).toBe(`mp-123`)
      const link = doc_query(`td a[href]`)
      const attrs = [`href`, `target`, `rel`].map((attr) => link.getAttribute(attr))
      expect(attrs).toStrictEqual([`/materials/mp-123`, `_blank`, `noopener`])
      expect(link.textContent).toBe(`mp-123`)
    })

    // The ID is rendered as escaped text (never markup); a link only for safe, non-null hrefs
    const xss_id = `<img src=x onerror=alert(1)>`
    test.each([
      [`entry_href returns null`, `mp-456`, () => null, null],
      [`entry_href not provided`, `mp-456`, undefined, null],
      [`javascript URL`, `mp-unsafe`, () => `javascript:alert(1)`, null],
      [`data URL`, `mp-unsafe`, () => `data:text/html,<script>alert(1)</script>`, null],
      [`vbscript URL`, `mp-unsafe`, () => `vbscript:msgbox("xss")`, null],
      [`HTML in entry_id, linked`, xss_id, () => `/materials/test`, `/materials/test`],
      [`HTML in entry_id, unlinked`, xss_id, undefined, null],
    ] as [string, string, (() => string | null) | undefined, string | null][])(
      `entry_href: %s`,
      (_desc, entry_id, href, link) => {
        mount_table_with_single_entry({ entry_id }, { entry_href: href })
        expect(document.querySelector(`td img`)).toBeNull()
        expect(document.querySelector(`td a[href]`)?.getAttribute(`href`) ?? null).toBe(link)
        expect(document.body.textContent).toContain(entry_id)
      },
    )
  })

  test(`lists only polymorph groups with counts; selecting one filters the table, an invalid value shows all`, () => {
    mount_stats_table({ stable_entries: polymorph_entries })
    const poly_select = get_table_filter_select(`Polymorphs`)
    if (!poly_select) throw new Error(`Polymorphs select not rendered`)
    // Li2O has only 1 entry → not in dropdown
    expect(
      Array.from(poly_select.options).map((opt) => [opt.value, opt.textContent?.trim()]),
    ).toStrictEqual([
      [``, `all`],
      [`Fe2O3`, `Fe2O3 (2)`],
    ])
    set_select(poly_select, `Fe2O3`)
    expect(document.querySelectorAll(`tbody tr`)).toHaveLength(2)
    expect(doc_query(`.filter-count`).textContent?.trim()).toBe(`2 entries`)
    expect(doc_query(`tbody`).textContent).not.toContain(`Li`)
    const invalid_option = document.createElement(`option`)
    invalid_option.value = `nonexistent-formula`
    invalid_option.textContent = `invalid`
    poly_select.append(invalid_option)
    set_select(poly_select, invalid_option.value)
    expect(document.querySelectorAll(`tbody tr`)).toHaveLength(3)
  })

  describe(`subsystem_coverage`, () => {
    // oxfmt-ignore
    test.each([
      { desc: `pairs ignore zero amounts and count both key orders`, system: `Li-Fe-O`,
        compositions: [{ Li: 1, Fe: 1 }, { Fe: 1, O: 1 }, { O: 0, Fe: 1, Li: 1 }],
        chips: [`Fe-Li 2`, `Fe-O 1`, `Li-O 0`] },
      { desc: `a ternary entry increments all 3 pairs`, system: `Li-Fe-O`,
        compositions: [{ Li: 1, Fe: 1, O: 2 }], chips: [`Fe-Li 1`, `Fe-O 1`, `Li-O 1`] },
      { desc: `quaternary system has 6 pairs`, system: `Li-Fe-P-O`,
        compositions: [{ Li: 1, Fe: 1, P: 1, O: 4 }],
        chips: [`Fe-Li 1`, `Fe-O 1`, `Fe-P 1`, `Li-O 1`, `Li-P 1`, `O-P 1`] },
    ])(`$desc`, ({ system, compositions, chips }) => {
      mount_stats({
        phase_stats: mock_stats({ chemical_system: system }),
        stable_entries: compositions.map((composition) => mock_entry({ composition })),
      })
      const header = doc_query(`[data-testid="pd-binary-subsystem-coverage"]`)
      expect(header.textContent).toContain(`Binary subsystem coverage (${chips.length} pairs)`)
      expect(header.querySelector(`.copy-button`)).toBeNull()
      const chip_text = Array.from(document.querySelectorAll(`.subsystem-chip`), (chip) =>
        chip.textContent?.trim(),
      )
      expect(chip_text.toSorted()).toStrictEqual(chips)
    })

    test.each([
      { desc: `binary`, system: `Fe-O` },
      { desc: `null phase_stats`, system: null },
    ])(`hidden for $desc system`, ({ system }) => {
      mount_stats({
        phase_stats: system ? mock_stats({ chemical_system: system }) : null,
        stable_entries: system ? [mock_entry({ composition: { Fe: 1, O: 1 } })] : [],
      })
      expect(document.querySelector(`.subsystem-coverage`)).toBeNull()
      if (!system) expect(document.querySelectorAll(`.info-row`)).toHaveLength(0)
    })
  })
})
