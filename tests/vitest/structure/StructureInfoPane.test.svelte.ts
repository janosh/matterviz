import StructureInfoPane from '#lib/structure/StructureInfoPane.svelte'
import type { AnyStructure } from '#lib'
import * as rdf from '#lib/rdf/compute-rdf.ts'
import * as coordination from '#lib/coordination/compute-coordination.ts'
import * as angles from '#lib/bond-angles/compute-bond-angles.ts'
import * as topology_graph from '#lib/topology/graph.ts'
import * as rings from '#lib/topology/rings.ts'
import * as shells from '#lib/topology/shells.ts'
import type { Vec3 } from '#lib/math.ts'
import type { SymmetryDataset, WyckoffPos } from '#lib/symmetry/index.ts'
import { type ComponentProps, mount, tick } from 'svelte'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { bind_props, doc_query, set_input } from '../setup.ts'
import { get_dummy_structure, make_wyckoff_dataset } from '../test-fixtures.ts'

// The RDF worker client binds its compute on import, before a spy could replace it
vi.mock(`#lib/rdf/compute-rdf.ts`, async (import_original) => {
  const actual = await import_original<typeof rdf>()
  return { ...actual, compute_rdfs: vi.fn(actual.compute_rdfs) }
})

describe(`StructureInfoPane`, () => {
  beforeEach(() => {
    document.body.innerHTML = ``
  })
  afterEach(() => vi.restoreAllMocks())

  const mount_info_pane = (props: ComponentProps<typeof StructureInfoPane>) =>
    mount(StructureInfoPane, { target: document.body, props })

  const make_sym_data = (position_count = 1): SymmetryDataset => {
    const positions = Array.from({ length: position_count }, (): Vec3 => [0, 0, 0])
    const numbers = Array<number>(position_count).fill(1)
    return {
      ...make_wyckoff_dataset(positions, numbers, Array<null>(position_count).fill(null)),
      number: 227,
      hm_symbol: `F d -3 m`,
      hall_number: 523,
      pearson_symbol: `cF4`,
      operations: [{ rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] }],
      std_cell: { lattice: { basis: [5, 0, 0, 0, 5, 0, 0, 0, 5] }, positions, numbers },
    }
  }

  // One single-site Wyckoff row per atom, so row and card counts track atom_count together
  const rows_per_site = (atom_count: number): WyckoffPos[] =>
    Array.from({ length: atom_count }, (_, idx) => ({
      wyckoff: `1a`,
      elem: `H`,
      abc: [0, 0, 0],
      site_indices: [idx],
    }))

  test.each([
    [`small`, 1, true],
    [`collapsed_with_toggle`, 50, false],
    [`upper_bound_collapsed`, 500, false],
  ] as const)(
    `symmetry table threshold behavior: %s`,
    async (_scenario_name, atom_count, expanded_by_default) => {
      const structure = get_dummy_structure(`H`, atom_count, true)
      const rows = $state({ wyckoff_positions: rows_per_site(atom_count) })
      mount_info_pane(
        bind_props({ structure, pane_open: true, sym_data: make_sym_data(atom_count) }, rows),
      )

      const content = document.body.textContent || ``
      expect(content).toContain(`(${atom_count} sites)`)
      expect(document.querySelector(`.sites`)).toBeNull()
      expect(document.querySelectorAll(`.site-card`)).toHaveLength(0)
      const default_row_count = expanded_by_default ? atom_count : 0

      const wyckoff = doc_query<HTMLDetailsElement>(`.wyckoff`)
      expect(wyckoff.open).toBe(expanded_by_default)
      const wyckoff_rows = () => document.querySelectorAll(`.wyckoff-row`)
      expect(wyckoff_rows()).toHaveLength(default_row_count)

      wyckoff.querySelector(`summary`)?.click()
      await tick()
      expect(wyckoff_rows()).toHaveLength(atom_count - default_row_count)
      // the session rebuilds equal rows on every displayed change: the user's toggle stays
      rows.wyckoff_positions = rows_per_site(atom_count)
      await tick()
      expect(wyckoff.open).toBe(!expanded_by_default)
    },
  )

  // The pane must highlight whatever site indices its rows carry, which the session has
  // already re-expressed onto the displayed (conventional/primitive/supercell) structure — it
  // must not recompute rows from sym_data, whose indices address the analyzed cell only
  test(`Wyckoff row hover and click forward the row's (displayed) site indices`, async () => {
    const state = $state({ highlighted_sites: [] as number[], selected_sites: [] as number[] })
    mount_info_pane(
      bind_props(
        {
          structure: get_dummy_structure(`H`, 10, true),
          pane_open: true,
          sym_data: make_sym_data(2),
          wyckoff_positions: [
            { wyckoff: `8c`, elem: `H`, abc: [0, 0, 0] as Vec3, site_indices: [3, 5, 9] },
          ],
        },
        state,
      ),
    )
    const row = doc_query<HTMLTableRowElement>(`.wyckoff-row`)
    expect(row.textContent).toContain(`8c`)
    row.dispatchEvent(new MouseEvent(`mouseenter`, { bubbles: true }))
    expect(state.highlighted_sites).toEqual([3, 5, 9])
    row.click()
    await tick()
    expect(state.selected_sites).toEqual([3, 5, 9])
    expect(document.querySelectorAll(`.site-card`)).toHaveLength(3)
    row.dispatchEvent(new MouseEvent(`mouseleave`, { bubbles: true }))
    expect(state.highlighted_sites).toEqual([])
  })

  // A closed pane stays mounted (display:none) with its tips, but must not build site cards.
  // The tips must match Structure.svelte's plain-letter handlers.
  test(`closed pane keeps the keyboard tip and builds no site cards`, () => {
    mount_info_pane({
      structure: get_dummy_structure(`H`, 3, true),
      pane_open: false,
      selected_sites: [0, 1, 2],
    })
    expect(document.querySelectorAll(`.site-card`)).toHaveLength(0)
    expect(document.body.textContent).toContain(
      `Press f for fullscreen, i to toggle this pane, g for multi-view, r to reset the view`,
    )
  })

  test(`selected cards hover, copy, and keyboard navigate; search selects sites`, async () => {
    const structure = get_dummy_structure(`H`, 3, true)
    // a numeric-string magmom (as some parsers store it) still shows, so do non-collinear ones
    structure.sites[0].properties = { selective_dynamics: [true, false, true], magmom: `2.5` }
    structure.sites[1].properties = { magmoms: [0, 0, 1.5], forces: [0, 3, 4], magmom: [] }
    const state = $state({
      highlighted_sites: [] as number[],
      hovered_site_idx: null as number | null,
      selected_sites: [0, 1, 2],
      pane_open: true,
    })
    // afterEach restores this spy
    const clipboard_spy = vi.spyOn(navigator.clipboard, `writeText`).mockResolvedValue()
    mount_info_pane(bind_props({ structure }, state))
    const site_cards = () => Array.from(document.querySelectorAll<HTMLElement>(`.site-card`))
    expect(site_cards()).toHaveLength(3)
    const [card_0, card_1] = site_cards().map((card) => card.textContent)
    // selective dynamics show as (true, false, true), not (1, 0, 1)
    for (const text of [`Frac.`, `Cart.`, `(true, false, true)`, `2.5 μB`])
      expect(card_0).toContain(text)
    for (const text of [`(0, 0, 1.5) μB`, `5 eV/Å`]) expect(card_1).toContain(text)
    expect(card_1).not.toContain(`()`) // an empty magmom shows nothing
    expect(document.querySelector(`.site-color`)).toBeNull()

    const site_row = site_cards()[1]
    site_row.dispatchEvent(new MouseEvent(`mouseenter`, { bubbles: true }))
    expect(state.highlighted_sites).toEqual([1])
    expect(state.hovered_site_idx).toBe(1)
    site_row.dispatchEvent(new MouseEvent(`mouseleave`, { bubbles: true }))
    expect(state.highlighted_sites).toEqual([])
    expect(state.hovered_site_idx).toBeNull()
    // closing the pane (Esc) under the pointer unmounts the card without a mouseleave, which
    // used to leave its atom highlighted; a hover from the 3D scene survives the close
    site_row.dispatchEvent(new MouseEvent(`mouseenter`, { bubbles: true }))
    state.pane_open = false
    await tick()
    expect([state.highlighted_sites, state.hovered_site_idx]).toEqual([[], null])
    state.hovered_site_idx = 2
    state.pane_open = true
    await tick()
    state.pane_open = false
    await tick()
    expect(state.hovered_site_idx).toBe(2)
    state.hovered_site_idx = null
    state.pane_open = true
    await tick()

    const filter_input = doc_query<HTMLInputElement>(`input[aria-label="Find site"]`)
    set_input(filter_input, `H2`)
    await tick()

    expect(site_cards()).toHaveLength(3) // searching does not change the selection
    const match = doc_query<HTMLButtonElement>(`.site-matches button`)
    expect(match.textContent?.trim()).toBe(`H2`)
    match.click()
    await tick()
    expect(state.selected_sites).toEqual([1])
    expect(site_cards()).toHaveLength(1)
    expect(site_cards()[0].textContent).toContain(`H2`)
    expect(filter_input.value).toBe(``)

    site_cards()[0].dispatchEvent(new KeyboardEvent(`keydown`, { key: `c`, bubbles: true }))
    expect(clipboard_spy).toHaveBeenCalledWith(expect.stringContaining(`Hydrogen`))

    set_input(filter_input, `H1`)
    await tick()
    doc_query(`.site-matches button`).dispatchEvent(
      new MouseEvent(`click`, { bubbles: true, shiftKey: true }),
    )
    await tick()
    expect(state.selected_sites).toEqual([1, 0])

    site_cards()[0].focus()
    site_cards()[0].dispatchEvent(
      new KeyboardEvent(`keydown`, { key: `ArrowDown`, bubbles: true }),
    )
    expect(document.activeElement).toBe(site_cards()[1])
  })

  test.each([30, 600])(
    `inspects selected displayed sites in a %i-atom view`,
    async (atom_count) => {
      const structure = get_dummy_structure(`H`, 1, true)
      const displayed_structure = get_dummy_structure(`O`, atom_count, true)
      const last_site = displayed_structure.sites[atom_count - 1]
      last_site.properties = {
        force: [3, 4, 0],
        magmom: 2,
        orig_site_idx: 0,
        orig_unit_cell_idx: 0,
        completion_image: true,
      }
      last_site.provenance = { image_of: 0, unit_cell_idx: 0, completion: true }
      const state = $state({ selected_sites: [atom_count - 1], displayed_structure })
      mount_info_pane(bind_props({ structure, pane_open: true }, state))
      const cards = document.querySelectorAll(`.site-card`)
      expect(cards).toHaveLength(1)
      expect(cards[0].textContent).toContain(`O${atom_count}`)
      expect(cards[0].textContent).toContain(`5 eV/Å`)
      expect(cards[0].textContent).toContain(`2 μB`)
      for (const key of [`orig_site_idx`, `orig_unit_cell_idx`, `completion_image`])
        expect(cards[0].textContent).toContain(key)
      expect(cards[0].textContent).not.toContain(`image_of`)
      expect(document.body.textContent).toContain(`(1 sites)`)
      const search = doc_query<HTMLInputElement>(`input[aria-label="Find site"]`)
      set_input(search, `O`)
      await tick()
      expect(document.querySelectorAll(`.site-matches button`)).toHaveLength(20)
      set_input(search, `not-an-element`)
      await tick()
      expect(document.querySelector(`.site-matches`)?.textContent).toContain(
        `No matching sites`,
      )
      state.selected_sites = Array.from({ length: atom_count }, (_, idx) => idx)
      await tick()
      expect(document.querySelectorAll(`.site-card.selected`)).toHaveLength(
        Math.min(atom_count, 100),
      )
      if (atom_count > 100) {
        doc_query<HTMLButtonElement>(`.pager button:last-child`).click()
        await tick()
        expect(doc_query(`.site-card`).getAttribute(`data-site-idx`)).toBe(`100`)
      }
      // Display transforms can temporarily hide selected image sites without clearing them.
      state.selected_sites = [0, atom_count - 1]
      state.displayed_structure = structure
      await tick()
      expect(document.querySelectorAll(`.site-card`)).toHaveLength(1)
      expect(doc_query(`.selected-sites h4`).textContent).toBe(`Selected sites (1)`)
      expect(state.selected_sites).toEqual([0, atom_count - 1])
      state.selected_sites = [atom_count - 1]
      await tick()
      expect(document.querySelectorAll(`.site-card`)).toHaveLength(0)
      expect(doc_query(`.selected-sites h4`).textContent).toBe(`Selected sites (0)`)
      state.displayed_structure = displayed_structure
      await tick()
      expect(doc_query(`.site-card`).getAttribute(`data-site-idx`)).toBe(`${atom_count - 1}`)
    },
  )

  test.each([true, false])(`analysis mounts on demand with crystal=%s`, async (periodic) => {
    const crystal = get_dummy_structure(`H`, 2, true)
    const structure = periodic ? crystal : { sites: crystal.sites }
    const displayed_structure = get_dummy_structure(`O`, 10, periodic)
    const rdf_spy = vi.mocked(rdf.compute_rdfs)
    const cn_spy = vi.spyOn(coordination, `compute_coordination_nums`)
    const angle_spy = vi.spyOn(angles, `compute_bond_angles`)
    const props = $state<{ structure: AnyStructure; pane_open: boolean }>({
      structure,
      pane_open: true,
    })
    mount_info_pane(
      bind_props({ displayed_structure, bonding_strategy: `explicit_only` as const }, props),
    )
    for (const spy of [rdf_spy, cn_spy, angle_spy]) expect(spy).not.toHaveBeenCalled()
    doc_query(`.analysis summary`).click()
    // the plots load on opening: wait for the first one to mount
    await vi.waitFor(() => expect(periodic ? rdf_spy : cn_spy).toHaveBeenCalled(), {
      timeout: 8000, // first import compiles three plot modules: slow on CI, under testTimeout
    })
    const selector = doc_query<HTMLSelectElement>(
      `select[aria-label="Structure analysis plot"]`,
    )
    expect(selector.value).toBe(periodic ? `rdf` : `coordination`)
    expect([...selector.options].some((option) => option.value === `rdf`)).toBe(periodic)
    if (periodic) {
      expect(rdf_spy.mock.lastCall?.slice(0, 2)).toEqual([
        structure,
        { cutoff: 8, n_bins: 80, pbc: undefined, mode: `full` },
      ])
      expect(cn_spy).not.toHaveBeenCalled()
    }
    selector.value = `coordination`
    // happy-dom does not match selected options with :checked; supply the native DOM result.
    const checked_option = vi
      .spyOn(selector, `querySelector`)
      .mockReturnValue(selector.options[periodic ? 1 : 0])
    selector.dispatchEvent(new Event(`change`, { bubbles: true }))
    await tick()
    expect(cn_spy).toHaveBeenCalledWith(structure, { strategy: `explicit_only` })
    expect(angle_spy).not.toHaveBeenCalled()
    const topology_spies = [
      vi.spyOn(shells, `coordination_sequences`),
      vi.spyOn(rings, `ring_statistics`),
    ]
    // both bond as the scene does
    const graph_spy = vi.spyOn(topology_graph, `structure_bond_graph`)
    for (const [idx, kind] of [`shells`, `rings`].entries()) {
      selector.value = kind
      checked_option.mockReturnValue(selector.options[idx + (periodic ? 3 : 2)])
      selector.dispatchEvent(new Event(`change`, { bubbles: true }))
      await tick()
      expect(topology_spies[idx]).toHaveBeenCalledOnce()
      expect(graph_spy).toHaveBeenCalledTimes(idx + 1)
      expect(graph_spy.mock.lastCall).toEqual([
        structure,
        expect.objectContaining({ strategy: `explicit_only` }),
      ])
    }
    selector.value = `angles`
    checked_option.mockReturnValue(selector.options[periodic ? 2 : 1])
    selector.dispatchEvent(new Event(`change`, { bubbles: true }))
    await tick()
    expect(angle_spy).toHaveBeenCalledWith(structure, {
      strategy: `explicit_only`,
      center_elements: undefined,
      neighbor_elements: undefined,
    })
    const next_structure = { ...structure, sites: structure.sites.slice(0, 1) }
    props.structure = next_structure
    await tick()
    expect(selector.value).toBe(`angles`)
    expect(angle_spy).toHaveBeenLastCalledWith(
      next_structure,
      expect.objectContaining({ strategy: `explicit_only` }),
    )
    props.pane_open = false
    await tick()
    expect(document.querySelector(`.analysis`)).toBeNull()
    const call_count = angle_spy.mock.calls.length
    props.structure = structure
    await tick()
    expect(angle_spy).toHaveBeenCalledTimes(call_count)
    props.pane_open = true
    await tick()
    expect(doc_query<HTMLSelectElement>(`.analysis select`).value).toBe(`angles`)
    if (periodic) {
      props.structure = { sites: crystal.sites }
      await tick()
      expect(doc_query<HTMLSelectElement>(`.analysis select`).value).toBe(`coordination`)
      expect(document.querySelector(`.analysis option[value="rdf"]`)).toBeNull()
    }
    doc_query(`.analysis summary`).click()
    await tick()
    expect(document.querySelector(`.analysis select`)).toBeNull()
  })

  // A cell transform's scaled charge carried float noise (4.000000000000149) into the row
  test.each([
    [4.000000000000149, `4e`],
    [-2, `−2e`],
    [undefined, `0e`],
  ])(`formats a structure charge of %s as %s`, (charge, expected) => {
    mount_info_pane({
      structure: { ...get_dummy_structure(`H`, 1, true), charge },
      pane_open: true,
    })
    expect(doc_query(`[data-testid="structure-charge"]`).textContent).toBe(
      `Charge ${expected}`,
    )
  })

  // a parsed frame's derived pressure showed its float noise (-4.806530916000001)
  test(`shows scalar structure properties with numbers rounded, skipping arrays`, () => {
    // oxfmt-ignore
    const properties = { energy: -6.5, pressure: -4.806530916000001, config_type: `bulk`, stress: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }
    mount_info_pane({
      structure: { ...get_dummy_structure(`H`, 1, true), properties },
      pane_open: true,
    })
    const row = (key: string) =>
      document.querySelector(`[data-testid="structure-prop-${key}"]`)
    expect([`energy`, `pressure`, `config_type`].map((key) => row(key)?.textContent)).toEqual([
      `Energy −6.5`,
      `Pressure −4.80653`,
      `Config Type bulk`,
    ])
    expect(row(`stress`)).toBeNull()
  })

  test(`renders symmetry between Cell and Selected sites when sym_data is present`, () => {
    const periodic_structure = get_dummy_structure(`H`, 4, true)
    // Structure headings precede the selected-site inspector.
    const headings = (count: number) =>
      [...document.querySelectorAll(`.structure-info h4`)]
        .slice(0, count)
        .map((heading) => heading.textContent?.trim())

    const { lattice } = periodic_structure
    mount_info_pane({
      structure: { ...periodic_structure, lattice: { ...lattice, volume: 1728 } },
      pane_open: true,
    })
    expect(document.body.textContent).not.toContain(`Space Group`)
    expect(document.body.textContent).toContain(`1728 Å³`) // not an SI-prefixed 1.73k
    expect(headings(3)).toEqual([`Structure`, `Cell`, `Selected sites (0)`])

    document.body.innerHTML = ``
    mount_info_pane({
      structure: periodic_structure,
      pane_open: true,
      sym_data: make_sym_data(),
    })
    expect(headings(4)).toEqual([`Structure`, `Cell`, `Symmetry`, `Selected sites (0)`])
    const with_sym_content = document.body.textContent ?? ``
    for (const cell_row of [`125 Å³, 0.054 g/cm³`, `5, 5, 5 Å`, `90°, 90°, 90°`]) {
      expect(with_sym_content).toContain(cell_row)
    }
    expect(with_sym_content).toContain(`227 (Fd-3m)`)
    expect(with_sym_content).toContain(`1 (0 trans, 1 rot, 0 roto-trans)`)
  })
})
