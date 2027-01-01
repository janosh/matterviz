// Headless StructureSession: the display pipeline (supercell, image atoms, element map),
// selection validated against what is displayed, invalidation on topology/transform/mode
// changes, edit-atoms operations with undo/redo, the edit-bonds layer and pane bookkeeping.
import { euclidean_dist, type Vec2, type Vec3 } from '#lib/math.ts'
import type { AnyStructure, StructureBond } from '#lib/structure/index.ts'
import { DEFAULT_ATOM_COLOR_CONFIG } from '#lib/structure/atom-properties.ts'
import { bond_records } from '#lib/structure/bond-rendering.ts'
import { explicit_only, get_bond_data } from '#lib/structure/bonding.ts'
import * as neighbor_list from '#lib/structure/neighbor-list.ts'
import { type StructureSession, MAX_HISTORY } from '#lib/structure/session.svelte.ts'
import { is_image_site, snapshot_topologies } from '#lib/structure/site.ts'
import { create_numeric_md_frame, FrameView } from '#lib/trajectory/frame.ts'
import { make_supercell } from '#lib/structure/supercell.ts'
import { analyze_structure_symmetry, transform_cell } from '#lib/symmetry/analyze.ts'
import { compute_polyhedra } from '#lib/structure/polyhedra.ts'
import { flushSync } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { flush_set } from '../setup.ts'
import {
  fcc_primitive_matrix,
  init_moyo_for_tests,
  make_crystal,
  make_rocksalt,
  make_srtio3,
} from '../test-fixtures.ts'
import { expect_same_bonds } from './geometry-fixtures.ts'
import { crystal, make_session } from './session-harness.svelte.ts'
import type { SessionHost } from './session-harness.svelte.ts'

// Rendered explicit bond lengths (Å, cell_shift included) to 1e-9 Å: a wrong shift is Å off
const bond_lengths = (structure: AnyStructure | undefined): number[] =>
  explicit_only(structure ?? { sites: [] }).map((bond) => Number(bond.bond_length.toFixed(9)))

// Integer supercell matrix scaling a, b, c by the given counts
const diagonal = (...counts: number[]): number[][] =>
  counts.map((count, row) => counts.map((_, col) => (row === col ? count : 0)))

beforeEach(() => vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] }))
afterEach(() => vi.useRealTimers())

describe(`display pipeline`, () => {
  it(`adds image atoms, tiles supercells and maps elements`, () => {
    const { host, session } = make_session()
    expect(session.displayed_structure?.sites).toHaveLength(3)
    flush_set(host, { show_image_atoms: true })
    const with_images = session.displayed_structure?.sites.length ?? 0
    expect(with_images).toBeGreaterThan(3)
    flush_set(host, { supercell_scaling: `2x1x1` })
    expect(session.supercell_structure?.sites).toHaveLength(6)
    expect(session.scaled_cell_displayed).toBe(true)
    expect(session.supercell_matrix).toStrictEqual(diagonal(2, 1, 1))
    expect(session.bond_edits_enabled).toBe(false)
    const original_input = session.tool_input
    flush_set(session, { element_mapping: { H: `Na` } })
    expect(
      session.displayed_structure?.sites.every((site) => site.species[0].element === `Na`),
    ).toBe(true)
    expect(session.tool_input?.sites.map((site) => site.species[0].element)).toStrictEqual(
      Array(3).fill(`Na`),
    )
    expect(session.tool_input?.sites.map((site) => site.xyz)).toStrictEqual(
      host.structure?.sites.map((site) => site.xyz),
    )
    expect(session.tool_input).not.toBe(original_input)
    // the info pane's and the exports' views carry the mapping too
    for (const view of [session.mapped_base_structure, session.mapped_normalized_structure])
      expect(view?.sites.map((site) => site.species[0].element)).toStrictEqual(
        Array(3).fill(`Na`),
      )
    expect(host.structure?.sites[0].species[0].element).toBe(`H`)
    flush_set(session, { element_mapping: undefined })
    expect(session.tool_input).toBe(original_input)
  })

  it(`keep_molecules_whole reassembles torn molecules in the displayed cell and supercell`, () => {
    // C-H 1 A apart through the a face of a 10 A cell
    const torn = make_crystal(10, [
      [`C`, [0.97, 0.5, 0.5]],
      [`H`, [0.07, 0.5, 0.5]],
    ])
    const { host, session } = make_session({ structure: torn })
    const ch_dist = () => {
      const [site_c, site_h] = session.displayed_structure?.sites ?? []
      return euclidean_dist(site_c.xyz, site_h.xyz)
    }
    expect(ch_dist()).toBeCloseTo(9, 10)
    flush_set(host, { keep_molecules_whole: true })
    expect(session.displayed_structure?.sites).toHaveLength(2)
    expect(ch_dist()).toBeCloseTo(1, 10)
    // centroid a = 1.02 after reassembly moves back one cell: C at -0.03, H at 0.07
    expect(session.displayed_structure?.sites.map((site) => site.abc[0])).toStrictEqual([
      expect.closeTo(-0.03, 12),
      expect.closeTo(0.07, 12),
    ])
    expect(host.structure?.sites[0].abc[0]).toBe(0.97) // the input stays wrapped
    // a drag keeps the last translations and runs no bond search per move: pulling H 4 A
    // from C would otherwise jump C a lattice vector mid-drag; the release unwraps afresh
    flush_set(host, { measure_mode: `edit-atoms` })
    const search = vi.spyOn(neighbor_list, `neighbor_query_cutoff`)
    session.dragging_atoms = true
    const c_abc = () => session.displayed_structure?.sites[0].abc[0]
    // C (wrapped 0.97, shown -0.03) dragged +0.5 A wraps to 0.02 in the input: shown at 0.02
    session.move_sites([0], [0.5, 0, 0])
    flushSync()
    expect(c_abc()).toBeCloseTo(0.02, 12)
    session.move_sites([0], [-0.5, 0, 0])
    session.move_sites([1], [4, 0, 0])
    flushSync()
    expect([c_abc(), search.mock.calls.length]).toStrictEqual([expect.closeTo(-0.03, 12), 0])
    flush_set(session, { dragging_atoms: false })
    expect(c_abc()).toBe(0.97)
    search.mockRestore()
    flush_set(host, { structure: torn, measure_mode: `distance`, supercell_scaling: `2x1x1` })
    const sites = session.displayed_structure?.sites ?? []
    expect(sites).toHaveLength(4)
    const by_element = (elem: string) =>
      sites.filter((site) => site.species[0].element === elem)
    for (const site_c of by_element(`C`)) {
      const dists = by_element(`H`).map((site_h) => euclidean_dist(site_c.xyz, site_h.xyz))
      expect(Math.min(...dists)).toBeCloseTo(1, 10)
    }
    // image atoms add no lone copy of a whole molecule's atom 0.05 A inside a face (C at
    // a = -0.005 after reassembly), while the wrapped view copies it to the far face
    const near_face = make_crystal(10, [
      [`C`, [0.995, 0.5, 0.5]],
      [`H`, [0.095, 0.5, 0.5]],
    ])
    flush_set(host, {
      structure: near_face,
      supercell_scaling: `1x1x1`,
      show_image_atoms: true,
    })
    expect(session.displayed_structure?.sites[0].abc[0]).toBeCloseTo(-0.005, 12)
    expect(session.displayed_structure?.sites).toHaveLength(2)
    flush_set(host, { keep_molecules_whole: false })
    expect(session.displayed_structure?.sites).toHaveLength(3)
  })

  // valid options can still fail the search (a cutoff 100 cells long overflows the image
  // cloud): the wrapped structure shows, one notice says why, a new structure or option retries
  it(`keep_molecules_whole falls back to the wrapped cell when the bond search throws`, () => {
    const options = $state({ value: { pair_cutoffs: { 'C-C': [0.5, 100] as Vec2 } } })
    const { host, session, notices } = make_session(
      { structure: make_crystal(1, [[`C`, [0.5, 0.5, 0.5]]]), keep_molecules_whole: true },
      { bonding_strategy: () => `pair_cutoffs`, bonding_options: () => options.value },
    )
    expect(session.displayed_structure?.sites[0].abc).toStrictEqual([0.5, 0.5, 0.5])
    flush_set(host, { structure: make_crystal(1, [[`C`, [0.5, 0.5, 0.5]]]) })
    const failed = () =>
      notices.filter((msg) => msg.startsWith(`Cannot keep molecules whole:`))
    expect(failed()).toHaveLength(1)
    expect(failed()[0]).toContain(`4000000 positions`)
    flush_set(options, { value: { pair_cutoffs: { 'C-C': [0.5, 0.9] } } })
    expect(session.displayed_structure?.sites).toHaveLength(1)
    expect(failed()).toHaveLength(1)
  })

  it(`keep_molecules_whole costs no extra bond search and carries the bonds over`, () => {
    // C-H torn through the a face, O-H through the b and c faces of a 10 A cell
    const frame = (shift: number) =>
      make_crystal(10, [
        [`C`, [0.97 - shift, 0.5, 0.5]],
        [`H`, [0.07 - shift, 0.5, 0.5]],
        [`O`, [0.3, 0.98, 0.98]],
        [`H`, [0.3, 0.06, 0.05]],
      ])
    const search = vi.spyOn(neighbor_list, `neighbor_query_cutoff`)
    const { host, session } = make_session({
      structure: frame(0),
      show_image_atoms: true,
      image_atom_completion: `boundary`,
    })
    // searches for one new frame: the image atoms' and, keeping molecules whole, the unwrap's
    const searches_per_frame = (shift: number): number => {
      search.mockClear()
      flush_set(host, { structure: frame(shift) })
      expect(session.displayed_structure?.sites.length).toBeGreaterThanOrEqual(4) // derives the frame
      return search.mock.calls.length
    }
    const searches_wrapped = searches_per_frame(0.001)
    expect(searches_wrapped).toBeGreaterThan(0)
    flush_set(host, { keep_molecules_whole: true })
    expect(searches_per_frame(0.002)).toBe(searches_wrapped)
    // the carried bonds (memo hit, no search) equal a fresh search of the unwrapped cell
    flush_set(host, { show_image_atoms: false })
    const unwrapped = session.displayed_structure
    if (!unwrapped || !(`lattice` in unwrapped)) throw new Error(`no unwrapped crystal`)
    const options = { pbc: unwrapped.lattice.pbc }
    search.mockClear()
    const carried = get_bond_data(unwrapped, `electroneg_ratio`, options)
    expect(search).not.toHaveBeenCalled()
    const fresh_copy = { ...unwrapped, sites: unwrapped.sites.map((site) => ({ ...site })) }
    const fresh = bond_records(get_bond_data(fresh_copy, `electroneg_ratio`, options))
    expect(search).toHaveBeenCalled()
    expect(fresh).toHaveLength(2)
    expect(bond_records(carried).some(({ cell_shift }) => cell_shift)).toBe(false) // both whole
    expect_same_bonds(carried, fresh)
  })

  // The host's $state deep-proxies its structure; the pipeline reads a plain copy (every site
  // read through a proxy trap was most of mounting 47k atoms), plain inputs pass through as is
  it(`reads a proxied input as one plain copy and plain inputs as they are`, () => {
    const { host, session } = make_session({ show_image_atoms: true })
    const not_proxied = (value: unknown) => structuredClone(value) !== undefined
    expect(() => structuredClone(host.structure?.sites[0].xyz)).toThrow(/could not be cloned/)
    const views = [
      session.normalized_structure,
      session.displayed_structure,
      session.tool_input,
    ]
    for (const view of views) {
      expect(
        view?.sites.every((site) => not_proxied(site.xyz) && not_proxied(site.species)),
      ).toBe(true)
    }
    expect(session.normalized_structure).toStrictEqual($state.snapshot(host.structure))
    // the copy subscribes to the input's identity only, not to every site it read
    const copy = session.plain_input
    const site = host.structure?.sites[0]
    if (site) site.label = `edited`
    flushSync()
    expect(session.plain_input).toBe(copy)
    // keys added and deleted through the proxy (not on its target) are what the copy holds
    host.structure = { ...crystal(), properties: { kept: 1, dropped: 2 } }
    if (host.structure.properties) {
      host.structure.properties.added = 3
      delete host.structure.properties.dropped
    }
    flushSync()
    expect(session.plain_input?.properties).toStrictEqual({ kept: 1, added: 3 })
    const plain = crystal()
    expect(make_session({}, { structure: () => plain }).session.normalized_structure).toBe(
      plain,
    )
    // a numeric trajectory frame is read as it is, without materializing its site records
    const numbers = Uint8Array.of(1, 8)
    const md_frame = create_numeric_md_frame(
      Array(6).fill(0),
      numbers,
      undefined,
      undefined,
      0,
      {},
      [],
    )
    const frame = new FrameView().update(md_frame).structure
    const materialize = vi.spyOn(frame, `sites`, `get`)
    expect(make_session({}, { structure: () => frame }).session.plain_input).toBe(frame)
    expect(materialize).not.toHaveBeenCalled()
    // a structure the viewer loads itself is proxied by the binding but read as it is
    session.adopt_structure(plain)
    flushSync()
    expect(() => structuredClone(host.structure?.sites[0].xyz)).toThrow(/could not be cloned/)
    expect(session.plain_input).toBe(plain)
  })

  // a typed 9-integer matrix builds the rotated supercell and reaches the scene unchanged
  it(`builds non-diagonal supercells from a typed matrix`, () => {
    const { host, session } = make_session({ structure: crystal(3) })
    flush_set(host, { supercell_scaling: `1 1 0, -1 1 0, 0 0 1` })
    expect(session.supercell_structure?.sites).toHaveLength(6)
    expect(session.scaled_cell_displayed).toBe(true)
    expect(session.supercell_matrix.flat()).toStrictEqual([1, 1, 0, -1, 1, 0, 0, 0, 1])
    // a matrix that does not parse (singular) shows the input cell
    flush_set(host, { supercell_scaling: `1 1 0, 1 1 0, 0 0 1` })
    expect(session.supercell_structure?.sites).toHaveLength(3)
    expect(session.supercell_matrix).toStrictEqual(diagonal(1, 1, 1))
  })

  // A large supercell builds in the same update as its input, as each trajectory frame's must
  // (a deferred build flashed a spinner and held the cell tiling at 1 every frame), and
  // edit-atoms keeps the input's sites selected: they lead the supercell
  it(`builds large supercells in the same update and keeps the selection`, () => {
    const { host, session } = make_session({
      structure: crystal(200),
      measure_mode: `edit-atoms`,
    })
    flush_set(host, { selected_sites: [0, 5], supercell_scaling: `2x2x2` })
    expect(session.displayed_structure?.sites).toHaveLength(1600)
    expect(session.supercell_matrix).toStrictEqual(diagonal(2, 2, 2))
    expect(host.selected_sites).toStrictEqual([0, 5])
    flush_set(host, { structure: crystal(200) }) // the next frame
    expect(session.displayed_structure?.sites).toHaveLength(1600)
    expect(session.supercell_matrix).toStrictEqual(diagonal(2, 2, 2))
  })

  // A caller-supplied supercell (phonon mode explorer) carries unit_cell_idx into a cell
  // that is not displayed; edits and coordination colors must index the displayed sites, not
  // follow those indices. Only the session's own supercell and image-atom provenance are followed.
  it(`ignores foreign unit_cell_idx on the input structure`, () => {
    const base = make_crystal(4, [
      [`Na`, [0, 0, 0]],
      [`Cl`, [0.5, 0.5, 0.5]],
    ])
    const foreign = make_supercell(base, [2, 1, 1])
    expect(foreign.sites.map((site) => site.provenance?.unit_cell_idx)).toStrictEqual([
      0, 1, 0, 1,
    ])
    const { host, session } = make_session({
      structure: foreign,
      show_image_atoms: true,
      atom_color_config: { ...DEFAULT_ATOM_COLOR_CONFIG, mode: `coordination` },
    })
    const displayed = session.displayed_structure?.sites ?? []
    expect(displayed.length).toBeGreaterThan(4)
    // the third displayed site is the second Na copy; deleting it must not resolve to site 0
    // (its unit-cell ancestor), and image atoms map to the displayed site they mirror
    expect([...session.scene_to_structure_indices([2])]).toStrictEqual([2])
    const image_idx = displayed.findIndex((site) => site.provenance?.image_of === 2)
    expect(image_idx).toBeGreaterThan(3)
    expect([...session.scene_to_structure_indices([image_idx])]).toStrictEqual([2])
    // coordination colors follow the same mapping: every displayed site gets its own value
    const values = session.property_colors?.values ?? []
    expect(values).toHaveLength(displayed.length)
    expect(values.slice(0, 4)).toStrictEqual(Array(4).fill(values[0]))
    expect(values[image_idx]).toBe(values[2])

    host.site_properties = [10, 20, 30, 40].map((charge) => ({ charge }))
    host.atom_color_config = {
      ...DEFAULT_ATOM_COLOR_CONFIG,
      mode: `property`,
      property_key: `charge`,
    }
    flushSync()
    expect(session.property_colors?.values.slice(0, 4)).toStrictEqual([10, 20, 30, 40])
    expect(session.property_colors?.values[image_idx]).toBe(30)
    expect(foreign.sites[2].properties).not.toHaveProperty(`charge`)

    // once the session tiles a supercell itself, its unit_cell_idx is followed
    flush_set(host, { supercell_scaling: `1x2x1` })
    expect(session.supercell_structure?.sites).toHaveLength(8)
    const site_idx = session.displayed_structure?.sites.findIndex(
      (site) => site.provenance?.unit_cell_idx === 3 && !is_image_site(site),
    )
    expect([...session.scene_to_structure_indices([site_idx ?? -1])]).toStrictEqual([3])
    expect(session.property_colors?.values[site_idx ?? -1]).toBe(40)
  })

  // coordination colors count the bonds the scene draws, so they follow the host's bonding_options
  it(`coordination colors follow bonding_options`, () => {
    const { host, session } = make_session({
      structure: make_rocksalt(),
      atom_color_config: { ...DEFAULT_ATOM_COLOR_CONFIG, mode: `coordination` },
    })
    expect(session.property_colors?.values).toStrictEqual(Array(8).fill(6))
    // no Na-Cl contact passes a 1.0 distance ratio, so the scene draws no bonds
    flush_set(host, { bonding_options: { max_distance_ratio: 1 } })
    expect(session.property_colors?.values).toStrictEqual(Array(8).fill(0))
  })

  it(`shows an already-materialized supercell as-is and falls back on invalid scaling`, () => {
    const { host, session } = make_session({
      supercell_scaling: `3x3x3`,
      apply_supercell_scaling: false,
    })
    expect(session.displayed_structure?.sites).toHaveLength(3)
    expect(session.scaled_cell_displayed).toBe(true)
    flush_set(host, { apply_supercell_scaling: true, supercell_scaling: `invalid` })
    expect(session.has_supercell).toBe(false)
    expect(session.displayed_structure?.sites).toHaveLength(3)
    expect(session.bond_edits_enabled).toBe(true)
  })
})

describe(`symmetry-aware display`, () => {
  // Primitive fcc Cu: the 1-atom input cell expands to a 4-atom conventional cell, so every
  // site-indexed consumer must be re-expressed onto the displayed cell
  const prim_fcc_cu = () =>
    make_crystal(fcc_primitive_matrix(3.61), [{ element: `Cu`, abc: [0, 0, 0] }])

  it(`maps Wyckoff rows and Wyckoff colors onto the displayed conventional cell`, async () => {
    await init_moyo_for_tests()
    const structure = prim_fcc_cu()
    const sym_data = await analyze_structure_symmetry(structure)
    const { host, session } = make_session({
      structure,
      sym_data,
      atom_color_config: {
        ...DEFAULT_ATOM_COLOR_CONFIG,
        mode: `wyckoff`,
        scale_type: `categorical`,
      },
    })
    expect(session.shows_input_frame).toBe(true)
    expect(session.wyckoff_rows).toStrictEqual([
      expect.objectContaining({ wyckoff: `4a`, elem: `Cu`, site_indices: [0] }),
    ])
    expect(session.property_colors?.values).toStrictEqual([`4a|Cu`])

    flush_set(host, { cell_type: `conventional` })
    expect(session.displayed_structure?.sites).toHaveLength(4)
    expect(session.shows_input_frame).toBe(false)
    // all four conventional-cell copies belong to the single 4a row ...
    expect(session.wyckoff_rows[0].site_indices).toStrictEqual([0, 1, 2, 3])
    // ... and are colored by it (indexing the analyzed cell would leave three `unknown`)
    expect(session.property_colors?.values).toStrictEqual(Array(4).fill(`4a|Cu`))
    expect(new Set(session.property_colors?.colors).size).toBe(1)

    // a supercell of the input cell stays in the input frame; image atoms join their row
    flush_set(host, {
      cell_type: `original`,
      supercell_scaling: `2x1x1`,
      show_image_atoms: true,
    })
    expect(session.shows_input_frame).toBe(true)
    const n_displayed = session.displayed_structure?.sites.length ?? 0
    expect(n_displayed).toBeGreaterThan(2)
    expect(session.wyckoff_rows[0].site_indices).toHaveLength(n_displayed)
    expect(session.property_colors?.colors).toHaveLength(n_displayed)

    // an element mapping relabels the displayed atoms; the orbits must still find them
    flush_set(session, { element_mapping: { Cu: `Au` } })
    expect(session.wyckoff_rows[0].site_indices).toHaveLength(n_displayed)

    flush_set(host, { atom_color_config: DEFAULT_ATOM_COLOR_CONFIG })
    expect(session.property_colors).toBeNull()
  })

  it.each([false, true])(
    `bakes a cell type switched to while editing atoms (symmetry ready: %s)`,
    async (ready) => {
      await init_moyo_for_tests()
      const structure = prim_fcc_cu()
      const sym_data = await analyze_structure_symmetry(structure)
      const { host, session } = make_session({
        structure,
        measure_mode: `edit-atoms`,
        sym_data: ready ? sym_data : null,
      })
      const cell_state = () => [
        host.cell_type,
        host.structure?.sites.length,
        session.history.undo_stack.length,
      ]
      flush_set(host, { cell_type: `conventional` })
      if (!ready) {
        // no symmetry data yet, so the original cell still shows: the pick stays, no bake
        expect(cell_state()).toStrictEqual([`conventional`, 1, 0])
        flush_set(host, { selected_sites: [0], sym_data })
      }
      // the 4-atom conventional cell became the raw structure, one undo away from the input
      expect(cell_state()).toStrictEqual([`original`, 4, 1])
      expect(host.selected_sites).toStrictEqual([]) // picked on the previous cell
      // so edits hit the picked site of the baked cell
      flush_set(host, { selected_sites: [3] })
      expect(session.delete_selected()).toBe(true)
      flushSync()
      expect(host.structure?.sites).toHaveLength(3)
    },
  )

  it(`reports a failed cell transform and resets the cell type`, async () => {
    await init_moyo_for_tests()
    vi.spyOn(console, `error`).mockImplementation(() => {})
    const structure = prim_fcc_cu()
    const valid = await analyze_structure_symmetry(structure)
    const sym_data = { ...valid, std_cell: { ...valid.std_cell, numbers: [999] } }
    const { host, session, notices } = make_session({ structure, sym_data })
    flush_set(host, { cell_type: `conventional` })
    const notice = `Failed to transform cell to conventional: Unknown atomic number: 999`
    expect(notices).toStrictEqual([notice])
    expect([host.cell_type, session.base_structure?.sites.length]).toStrictEqual([
      `original`,
      1,
    ])
    // a host that keeps the failing cell type hears of it once, not on every update
    const stuck = make_session({ structure, sym_data }, { set_cell_type: () => {} })
    flush_set(stuck.host, { cell_type: `conventional` })
    flush_set(stuck.host, { show_image_atoms: true })
    expect([stuck.host.cell_type, stuck.notices]).toStrictEqual([`conventional`, [notice]])
  })

  // An input already in the requested cell bakes to itself: no undo entry, the pick stays
  it(`skips the bake when the cell type leaves the cell unchanged`, async () => {
    await init_moyo_for_tests()
    const prim = prim_fcc_cu()
    const conventional = transform_cell(
      prim,
      `conventional`,
      await analyze_structure_symmetry(prim),
    )
    const sym_data = await analyze_structure_symmetry(conventional)
    const { host, session } = make_session({
      structure: conventional,
      sym_data,
      measure_mode: `edit-atoms`,
    })
    const input = host.structure
    flush_set(host, { selected_sites: [2], cell_type: `conventional` })
    expect(host.cell_type).toBe(`original`)
    expect(host.structure).toBe(input)
    expect(session.history.undo_stack).toHaveLength(0)
    expect(host.selected_sites).toStrictEqual([2])
  })
})

// SrTiO3 with Ti in the body center: its octahedron sits inside the cell, so the default
// draws only the face copies, while face-atom completion adds the Ti bonded to the face O
it(`switching image_atom_completion rebuilds the displayed atoms`, () => {
  const { host, session } = make_session({
    show_image_atoms: true,
    structure: make_srtio3(`body`),
  })
  const completion_elements = () =>
    (session.displayed_structure?.sites ?? [])
      .filter((site) => site.provenance?.completion)
      .map((site) => site.species[0].element)
  expect(session.displayed_structure?.sites).toHaveLength(15) // 5 sites + 10 face copies
  expect(completion_elements()).toStrictEqual([])
  for (const [completion, expected] of [
    [`boundary`, [`Ti`, `Ti`, `Ti`, `Ti`, `Ti`, `Ti`]],
    [`none`, []],
  ] as const) {
    flush_set(host, { image_atom_completion: completion })
    expect(completion_elements(), completion).toStrictEqual(expected)
  }
})

// Completion runs on the edited bond graph: bond edits reach it as the structure's explicit
// bonds. Ti with 3 close O is below the minimum CN of 4, so it is stamped no polyhedron center;
// adding a bond to the far O makes it one, stamped and drawn.
it(`a bond edit that makes a new polyhedron center stamps it and draws it`, () => {
  // oxfmt-ignore
  const structure = make_crystal(10, [
    [`Ti`, [0.5, 0.5, 0.5]], [`O`, [0.6, 0.6, 0.6]], [`O`, [0.4, 0.4, 0.6]],
    [`O`, [0.4, 0.6, 0.4]], [`O`, [0.1, 0.5, 0.5]],
  ])
  const { session } = make_session({
    structure,
    show_image_atoms: true,
    measure_mode: `edit-bonds`,
  })
  const center = () => {
    const displayed = session.displayed_structure ?? { sites: [] }
    const bonds = get_bond_data(displayed, `electroneg_ratio`)
    const cns = compute_polyhedra(displayed, bonds).map((poly) => poly.vertex_site_idxs.length)
    return [displayed.sites[0]?.provenance?.polyhedron_center, cns]
  }
  expect(center()).toStrictEqual([false, []])
  session.push_bond_undo()
  flush_set(session, { added_bonds: [{ site_idx_1: 0, site_idx_2: 4, order: 1 }] })
  expect(center()).toStrictEqual([true, [4]])
})

// SrTiO3 with Ti on the corners: its 24 O corner copies go once Ti is no polyhedron center
it(`changing the polyhedra options rebuilds the completion copies`, () => {
  const { host, session } = make_session({
    show_image_atoms: true,
    structure: make_srtio3(`corner`),
    // the live options reach completion: a JSON round trip would turn the cap into null
    polyhedra_options: { max_neighbors: Infinity },
  })
  const completion_count = () =>
    session.displayed_structure?.sites.filter((site) => site.provenance?.completion).length
  expect(completion_count()).toBe(24)
  // an equal options object keeps the displayed structure (no rerun of the bond search)
  const displayed = session.displayed_structure
  flush_set(host, { polyhedra_options: { ...host.polyhedra_options } })
  expect(session.displayed_structure).toBe(displayed)
  // base Ti, the last face copy, the first O corner copy
  flush_set(host, { selected_sites: [0, 20, 21] })
  // O is no polyhedron center, so excluding it (as hiding it in the legend does) draws the
  // same copies: the displayed structure and the selection stay
  flush_set(host, { polyhedra_options: { excluded_center_elements: [`O`] } })
  expect(session.displayed_structure).toBe(displayed)
  expect(host.selected_sites).toStrictEqual([0, 20, 21])
  flush_set(host, { polyhedra_options: { excluded_center_elements: [`Ti`] } })
  expect(completion_count()).toBe(0)
  expect(host.selected_sites).toStrictEqual([0, 20]) // the corner copy is gone, the face copy stays
})

// Rocksalt in bonded mode completes Na and Cl octahedra across the faces. Excluding Na drops
// the Cl copies cornering Na octahedra and renumbers the Na copies cornering Cl ones: the
// selection, hover and radius override follow such a copy to its new index
it(`completion settings remap site state to the same copies`, () => {
  const { host, session } = make_session({
    show_image_atoms: true,
    structure: make_rocksalt(),
    polyhedra_options: { neighbor_mode: `bonded` },
  })
  const sites = () => session.displayed_structure?.sites ?? []
  const na_copy = sites().findLastIndex(
    (site) => site.provenance?.completion && site.species[0].element === `Na`,
  )
  const { abc, provenance } = sites()[na_copy]
  host.selected_sites = [0, na_copy]
  host.measured_sites = [na_copy]
  host.hovered_site_idx = na_copy
  session.site_radius_overrides.set(na_copy, 2)
  flushSync()
  flush_set(host, {
    polyhedra_options: { neighbor_mode: `bonded`, excluded_center_elements: [`Na`] },
  })
  const moved = sites().findIndex(
    (site) =>
      site.provenance?.image_of === provenance?.image_of && String(site.abc) === String(abc),
  )
  expect([moved > 0, moved < na_copy]).toStrictEqual([true, true])
  expect([host.selected_sites, host.measured_sites]).toStrictEqual([[0, moved], [moved]])
  expect(host.hovered_site_idx).toBe(moved)
  expect([...session.site_radius_overrides]).toStrictEqual([[moved, 2]])
  // An element mapping renumbers the copies too, without touching the options: K is no
  // excluded center, so the Cl copies cornering its octahedra come back ahead of the Na copy
  const token = (idx: number) => `${sites()[idx]?.provenance?.image_of}:${sites()[idx]?.abc}`
  const copy_token = token(moved)
  flush_set(session, { element_mapping: { Na: `K` } })
  const renumbered = sites().findIndex((_site, idx) => token(idx) === copy_token)
  expect(renumbered).toBeGreaterThan(moved)
  expect([host.selected_sites, host.hovered_site_idx]).toStrictEqual([
    [0, renumbered],
    renumbered,
  ])
})

// A same-topology frame or a drag moving a face atom inward drops its copy and renumbers the
// copies after it: state on another atom's copy follows that copy. A drag remaps on release,
// from the image set before the drag.
it.each([`frame`, `drag`] as const)(`image copies keep their state across a %s`, (how) => {
  const cell = (frac_x: number) =>
    make_crystal(5, [
      [`H`, [frac_x, 0.5, 0.5]],
      [`H`, [0, 0.3, 0.5]],
    ])
  const { host, session } = make_session({
    structure: cell(0),
    series_key: `frames`,
    show_image_atoms: true,
    image_atom_completion: `none`,
  })
  const sources = () =>
    session.displayed_structure?.sites.map((site) => site.provenance?.image_of)
  expect(sources()).toStrictEqual([undefined, undefined, 0, 1])
  flush_set(host, { selected_sites: [1, 3], hovered_site_idx: 3 })
  flush_set(session, { dragging_atoms: how === `drag` })
  flush_set(host, { structure: cell(0.2) })
  flush_set(session, { dragging_atoms: false })
  expect(sources()).toStrictEqual([undefined, undefined, 1])
  expect([host.selected_sites, host.hovered_site_idx]).toStrictEqual([[1, 2], 2])
})

// Polyhedra settings only renumber sites (or rebuild the displayed structure) while images
// show and get completed
it.each([
  [`images hidden`, { show_image_atoms: false }],
  [`completion off`, { show_image_atoms: true, image_atom_completion: `none` }],
] as const)(`polyhedra settings keep the selection with %s`, (_label, initial) => {
  const { host, session } = make_session(initial)
  flush_set(host, { selected_sites: [0] })
  const displayed = session.displayed_structure
  flush_set(host, { polyhedra_options: { min_neighbors: 5 } })
  expect(host.selected_sites).toStrictEqual([0])
  expect(session.displayed_structure).toBe(displayed)
})

describe(`selection validity`, () => {
  it(`never exposes a site index the displayed structure does not have`, () => {
    const { host, session } = make_session({ show_image_atoms: true })
    // the last site is an image atom: the dummy crystal puts all atoms on cell boundaries
    const count = session.displayed_structure?.sites.length ?? 0
    flush_set(host, { selected_sites: [0, count - 1], measured_sites: [0, count - 1] })
    expect(session.measured_sites).toStrictEqual([0, count - 1])
    flush_set(host, { show_image_atoms: false })
    // The pre-effect cleared the host picks before any consumer could read them
    expect(host.measured_sites).toStrictEqual([])
    expect(host.selected_sites).toStrictEqual([])
    // Even a stale write from a host is filtered against the displayed count
    // (the Python widget sends its site indices unchecked), and stays as the host wrote it
    const stale = { selected_sites: [-1, 0, 99], highlighted_sites: [99, 1, count] }
    flush_set(host, { measured_sites: [0, 99], hovered_site_idx: 99, ...stale })
    expect(session.measured_sites).toStrictEqual([0])
    expect(session.hovered_site_idx).toBeNull()
    expect([session.selected_sites, session.highlighted_sites]).toStrictEqual([[0], [1]])
    expect(host).toMatchObject(stale)
  })

  it.each([
    [{}, `label`],
    [NaN, `element`],
    [{}, `occu`],
    [NaN, `oxidation_state`],
  ] as const)(
    `keeps selection across frames with series key %j and clears it on %s or series change`,
    (series_key, field) => {
      const base = crystal()
      const { host, session } = make_session({ structure: base, series_key })
      host.selected_sites = [0]
      host.highlighted_sites = [1]
      host.hovered_site_idx = 1
      session.site_radius_overrides.set(0, 2)
      // A LAMMPS type mapping and hidden legend values describe one file's atoms: carried
      // over to the next file they would silently relabel its real H atoms
      session.element_mapping = { H: `Fe` }
      session.hidden_prop_vals.add(`H:1a`)
      flushSync()
      // Parsers allocate fresh species arrays per frame: equal content is the same topology
      host.structure = {
        ...base,
        sites: base.sites.map((site) => ({
          ...site,
          xyz: [...site.xyz] as Vec3,
          species: site.species.map((entry) => ({ ...entry })),
        })),
      }
      flushSync()
      const site_state = () => [
        host.selected_sites,
        [...session.site_radius_overrides],
        session.element_mapping,
        [...session.hidden_prop_vals],
      ]
      expect(site_state()).toStrictEqual([[0], [[0, 2]], { H: `Fe` }, [`H:1a`]])
      // Same site count and labels, one element swapped: a different topology
      host.structure = {
        ...base,
        sites: base.sites.map((site, idx) =>
          idx === 0 ? { ...site, species: [{ ...site.species[0], element: `Xe` }] } : site,
        ),
      }
      flushSync()
      expect(host.selected_sites).toStrictEqual([])
      flush_set(host, { selected_sites: [0] })
      // A frame changing only this field of one site is a different topology too
      const next = structuredClone(session.plain_input ?? base)
      const [site] = next.sites
      if (field === `label`) site.label = `changed`
      else if (field === `element`) site.species[0].element = `Ne`
      else site.species[0][field] = 0.5
      host.structure = next
      flushSync()
      expect(host.selected_sites).toStrictEqual([])
      flush_set(host, { selected_sites: [0] })
      flush_set(host, { structure: { ...base, sites: base.sites.slice(1) } })
      expect(site_state()).toStrictEqual([[], [], undefined, []])
      expect([host.highlighted_sites, host.hovered_site_idx]).toStrictEqual([[], null])
      flush_set(host, { selected_sites: [0] })
      flush_set(host, { series_key: {} })
      expect(host.selected_sites).toStrictEqual([])
    },
  )

  it(`uses explicit snapshot identity without rescanning labels and notices revision changes`, () => {
    const first = crystal()
    const identity = {}
    snapshot_topologies.set(first, identity)
    let displayed = $state.raw(first)
    const { host } = make_session({ series_key: {} }, { structure: () => displayed })
    flush_set(host, { selected_sites: [0] })
    const next = structuredClone(first)
    const label_read = vi.fn(() => first.sites[0].label)
    Object.defineProperty(next.sites[0], `label`, { get: label_read })
    snapshot_topologies.set(next, identity)
    displayed = next
    flushSync()
    expect(host.selected_sites).toStrictEqual([0])
    expect(label_read).not.toHaveBeenCalled()
    const reordered = { ...first, sites: first.sites.toReversed() }
    snapshot_topologies.set(reordered, {})
    displayed = reordered
    flushSync()
    expect(host.selected_sites).toStrictEqual([])
  })

  it(`preserves the selection through transforms in edit-atoms mode only`, () => {
    const { host } = make_session({ measure_mode: `edit-atoms`, supercell_scaling: `2x1x1` })
    // a 1x2x1 tiling puts another atom at the 2x1x1 copy's index 4: only input sites stay
    flush_set(host, { selected_sites: [0, 4] })
    flush_set(host, { supercell_scaling: `1x2x1` })
    expect(host.selected_sites).toStrictEqual([0])
    flush_set(host, { measure_mode: `distance` })
    expect(host.selected_sites, `mode switch clears`).toStrictEqual([])
    flush_set(host, { measured_sites: [0] })
    flush_set(host, { show_image_atoms: true })
    expect(host.measured_sites).toStrictEqual([])
  })

  it(`leaves edit-bonds mode with a notice when bond edits become unavailable`, () => {
    const { host, notices } = make_session({ measure_mode: `edit-bonds` })
    flush_set(host, { supercell_scaling: `2x2x2` })
    expect(host.measure_mode).toBe(`distance`)
    expect(notices).toContain(`Bond editing is only available for the original 1x1x1 cell`)
  })
})

describe(`edit-atoms`, () => {
  it(`deletes selected atoms (never images), remaps bonds, undoes/redoes both and clears history on external changes`, () => {
    const bonds: StructureBond[] = [
      { site_idx_1: 0, site_idx_2: 1, order: 1 },
      { site_idx_1: 1, site_idx_2: 2, order: 2 },
    ]
    const { host, session, notices } = make_session({
      measure_mode: `edit-atoms`,
      bonds: structuredClone(bonds),
      show_image_atoms: true,
    })
    const image_idx = (session.displayed_structure?.sites.length ?? 0) - 1
    // image atoms alone leave no base site to delete: no undo point, nothing rewritten
    flush_set(host, { selected_sites: [image_idx] })
    expect(session.delete_selected()).toBe(false)
    expect(session.history.undo_stack).toHaveLength(0)
    expect(host.selected_sites).toStrictEqual([image_idx])
    flush_set(host, { selected_sites: [0, image_idx] })
    expect(session.delete_selected()).toBe(true)
    flushSync()
    expect(host.structure?.sites).toHaveLength(2)
    expect(host.bonds).toStrictEqual([{ site_idx_1: 0, site_idx_2: 1, order: 2 }])
    expect(host.selected_sites).toStrictEqual([])
    expect(notices.at(-1)).toBe(`Deleted 1 site`)
    expect(session.history.undo_stack).toHaveLength(1)
    expect(session.undo()).toBe(true)
    flushSync()
    expect(host.structure?.sites).toHaveLength(3)
    expect(host.bonds).toStrictEqual(bonds)
    expect(session.history.redo_stack).toHaveLength(1)
    expect(session.redo()).toBe(true)
    flushSync()
    expect(host.structure?.sites).toHaveLength(2)
    expect(session.undo()).toBe(true)
    expect(session.undo(), `nothing left`).toBe(false)
    expect(session.history.redo_stack).toHaveLength(1)
    session.push_undo()
    expect(session.history.redo_stack, `a new edit invalidates redo`).toHaveLength(0)
    // the session's own edits kept the history; an external structure change clears it
    flushSync()
    flush_set(host, { structure: crystal(4) })
    expect(session.history.undo_stack).toHaveLength(0)
  })

  // a notebook streams a defect structure and its highlighted site in one update
  it.each([3, 4])(
    `a new %i-site structure clears stale highlights but keeps ones sent with it`,
    (n_sites) => {
      const { host } = make_session({ structure: crystal(4) })
      flush_set(host, { highlighted_sites: [1] })
      flush_set(host, { structure: crystal(n_sites) })
      expect(host.highlighted_sites).toStrictEqual([])
      flush_set(host, { highlighted_sites: [1] })
      flush_set(host, { structure: crystal(n_sites + 1), highlighted_sites: [2] })
      expect(host.highlighted_sites).toStrictEqual([2])
    },
  )

  it(`highlight and hover follow their atoms through a delete and drop on its undo`, () => {
    const { host, session } = make_session({
      measure_mode: `edit-atoms`,
      structure: crystal(4),
    })
    const atom_x = (idx: number) => host.structure?.sites[idx].xyz
    const second_atom = atom_x(1)
    flush_set(host, { selected_sites: [0], highlighted_sites: [1, 3], hovered_site_idx: 1 })
    expect(session.delete_selected()).toBe(true)
    flushSync()
    expect(host.highlighted_sites).toStrictEqual([0, 2])
    expect(host.hovered_site_idx).toBe(0)
    expect(atom_x(host.hovered_site_idx ?? -1)).toStrictEqual(second_atom)
    // undoing re-inserts site 0 in front, so the old indices would name other atoms
    expect(session.undo()).toBe(true)
    flushSync()
    expect(host.highlighted_sites).toStrictEqual([])
    expect(host.hovered_site_idx).toBeNull()
  })

  it(`duplicates into a new selection, changes elements and adds atoms with fractional coords`, () => {
    const { host, session, notices } = make_session({ measure_mode: `edit-atoms` })
    flush_set(host, { selected_sites: [1] })
    expect(session.duplicate_selected()).toBe(true)
    flushSync()
    expect(host.structure?.sites).toHaveLength(4)
    expect(host.selected_sites).toStrictEqual([3])
    expect(host.measured_sites).toStrictEqual([3])
    expect(host.structure?.sites[3].xyz).toStrictEqual([1.5, 0.5, 0.5])
    expect(session.change_element(`fe`)).toBe(true)
    flushSync()
    expect(host.structure?.sites[3].species[0].element).toBe(`Fe`)
    expect(host.structure?.sites[3].label).toBe(`Fe`)
    expect(session.change_element(`Xx`), `unknown symbol`).toBe(false)
    session.add_atom([0.5, 0.5, 0.5], `O`)
    flushSync()
    const added = host.structure?.sites[4]
    expect(added?.species[0].element).toBe(`O`)
    expect(added?.abc.every((coord) => Math.abs(coord - 0.5 / 5) < 1e-12)).toBe(true)
    expect(notices.at(-1)).toBe(`Added O at (0.50, 0.50, 0.50)`)
    expect(session.history.undo_stack).toHaveLength(3)
  })

  // Edits renumber supercell tiles and image copies: state on a copy must stay on its atom (a
  // 2x1x1 tile Cl at x=8.46 Å once turned into one at 5.64) or go. A measurement losing a member
  // goes whole: the angle [0, 1, copy] read on as the distance [0, 1].
  const add = (session: StructureSession) => session.add_atom([1.3, 1.1, 0.7], `C`)
  const edits: Record<string, (session: StructureSession, host: SessionHost) => unknown> = {
    add,
    duplicate: (session) => session.duplicate_selected(),
    're-element': (session) => session.change_element(`K`),
    'undo an add': (session) => session.undo(),
    'image toggle': (_session, host) => flush_set(host, { show_image_atoms: true }),
  }
  it.each([
    [`add`, `2x1x1`, false, false],
    [`add`, `1x1x1`, true, false],
    [`duplicate`, `1x1x1`, true, false],
    [`re-element`, `2x1x1`, false, true],
    [`undo an add`, `1x1x1`, true, false],
    [`image toggle`, `2x1x1`, false, true],
  ])(
    `%s in a %s cell (images %s) keeps copies on their atoms: %s`,
    (label, scaling, images, kept) => {
      const { host, session } = make_session({
        structure: make_rocksalt(),
        measure_mode: `edit-atoms`,
        supercell_scaling: scaling,
      })
      if (label === `undo an add`) add(session)
      flush_set(host, { show_image_atoms: images })
      const sites = () => session.displayed_structure?.sites ?? []
      const copy = sites().length - 1
      const copy_xyz = sites()[copy].xyz
      flush_set(host, {
        selected_sites: [1, copy],
        measured_sites: [0, 1, copy],
        hovered_site_idx: copy,
      })
      session.site_radius_overrides.set(copy, 1.2)
      edits[label](session, host)
      flushSync()
      const new_copy = kept
        ? sites().findIndex(({ xyz }) => String(xyz) === String(copy_xyz))
        : -1
      expect(
        kept ? sites()[host.hovered_site_idx ?? -1]?.xyz : host.hovered_site_idx,
      ).toStrictEqual(kept ? copy_xyz : null)
      expect([...session.site_radius_overrides.keys()]).toStrictEqual(kept ? [new_copy] : [])
      // the copies of site 1 and of the image's source become the selection
      if (label === `duplicate`) expect(host.selected_sites).toStrictEqual([8, 9])
      else if (label === `undo an add`) expect(host.selected_sites).toStrictEqual([])
      else {
        expect(host.selected_sites).toStrictEqual(kept ? [1, new_copy] : [1])
        expect(host.measured_sites).toStrictEqual(kept ? [0, 1, new_copy] : [])
      }
    },
  )

  it(`moves sites with wrapped fractional coordinates and caps history at MAX_HISTORY`, () => {
    const { host, session } = make_session({ measure_mode: `edit-atoms` })
    session.push_undo()
    session.move_sites([0], [5.5, 0, 0])
    flushSync()
    expect(host.structure?.sites[0].abc[0]).toBeCloseTo(0.1, 12)
    expect(host.structure?.sites[0].xyz[0]).toBeCloseTo(0.5, 12)
    // dragging a supercell copy moves the site it copies, once even with both selected
    flush_set(host, { supercell_scaling: `2x1x1` })
    const copies = (session.displayed_structure?.sites ?? []).flatMap((site, idx) =>
      session.to_base_site_idx(site, idx) === 0 ? [idx] : [],
    )
    expect(copies).toHaveLength(2)
    session.move_sites([copies[1]], [0.25, 0, 0])
    session.move_sites(copies, [0.25, 0, 0])
    flushSync()
    const lattice_a = 5
    expect(host.structure?.sites[0].xyz[0]).toBeCloseTo(1, 12)
    expect(copies.map((idx) => session.displayed_structure?.sites[idx].xyz[0])).toStrictEqual([
      expect.closeTo(1, 12),
      expect.closeTo(1 + lattice_a, 12),
    ])
    for (let step = 0; step < MAX_HISTORY + 5; step++) session.push_undo()
    expect(session.history.undo_stack).toHaveLength(MAX_HISTORY)
  })

  it(`reads its own writes back as built and the caller's replacements, not in-place edits`, () => {
    const { host, session } = make_session({ measure_mode: `edit-atoms` })
    const before = session.plain_input
    session.dragging_atoms = true
    session.push_undo()
    for (const _step of [1, 2]) {
      session.move_sites([0], [0.1, 0, 0])
      flushSync()
    }
    // no copy per frame: the write is read back as built and undo shares the session's copy
    const dragged = session.plain_input
    expect(session.history.undo_stack.at(-1)?.structure).toBe(before)
    expect(dragged?.sites[1]).toBe(before?.sites[1])
    expect(dragged?.sites[0].xyz[0]).toBeCloseTo((before?.sites[0].xyz[0] ?? 0) + 0.2, 12)
    flush_set(session, { dragging_atoms: false })
    // nor does the release or a later edit: every write is read back as built
    expect(session.plain_input).toBe(dragged)
    session.move_sites([0], [0.1, 0, 0])
    session.add_atom([1, 1, 1], `He`)
    flushSync()
    expect(session.plain_input?.sites[1]).toBe(before?.sites[1])
    expect(() => structuredClone(session.plain_input)).not.toThrow()
    // Inputs are immutable: an in-place edit goes unseen, a replacement is read (copied once)
    const site = host.structure?.sites[1]
    if (site) site.label = `edited`
    flushSync()
    expect(session.plain_input?.sites[1].label).toBe(before?.sites[1].label)
    if (host.structure) host.structure = { ...host.structure }
    flushSync()
    expect(session.plain_input?.sites[1].label).toBe(`edited`)
    // a structure the caller swaps in mid-drag is the input at once, before its effects end the
    // drag, not the session's last write
    session.dragging_atoms = true
    session.move_sites([0], [0.1, 0, 0])
    flushSync()
    host.structure = crystal(4)
    expect(session.plain_input?.sites).toHaveLength(4)
  })

  // a slab's vacuum axis is aperiodic: a dragged atom stays where dropped, not folded back in
  it(`wraps only the periodic axes when moving sites of a slab`, () => {
    const slab = make_crystal(5, [{ element: `H`, abc: [0.5, 0.5, 0.9] }], {
      pbc: [true, true, false],
    })
    const { host, session } = make_session({ structure: slab, measure_mode: `edit-atoms` })
    session.move_sites([0], [5.5, 0, 2])
    flushSync()
    const moved = host.structure?.sites[0]
    expect(moved?.abc[0], `periodic a axis wraps`).toBeCloseTo(0.6, 12)
    expect(moved?.abc[2], `aperiodic c keeps its out-of-cell coord`).toBeCloseTo(1.3, 12)
    expect(moved?.xyz[2]).toBeCloseTo(6.5, 12)
  })

  // own bonds address the raw site (1.95 -> 2.05 wraps twice), bound ones the normalized (once)
  it(`keeps explicit bond lengths when a moved site wraps across the cell`, () => {
    const { host, session } = make_session({
      structure: {
        ...make_crystal(10, [
          { element: `H`, abc: [0.9, 0.5, 0.5] },
          { element: `H`, abc: [1.95, 0.5, 0.5] },
        ]),
        properties: {
          bonds: [{ site_idx_1: 0, site_idx_2: 1, order: 1, cell_shift: [-1, 0, 0] }],
        },
      },
      bonds: [{ site_idx_1: 0, site_idx_2: 1, order: 1 }],
    })
    session.move_sites([1], [1, 0, 0])
    flushSync()
    const own_and_bound = [bond_lengths(host.structure), bond_lengths(session.base_structure)]
    expect(own_and_bound).toStrictEqual([[1.5], [1.5]])
  })

  // A zero c-vector (extXYZ `Lattice="... 0 0 0"`) parses fine but has no cart->frac inverse;
  // the pointer handlers must surface that as a notice instead of throwing, and keep editing
  // xyz while leaving abc alone. A drag fires move_sites on every pointer move, so the notice
  // is shown once per loaded structure (not once per edit) and again after an external load
  it(`edits a singular-lattice crystal with a single notice instead of throwing`, () => {
    // oxfmt-ignore
    const make_singular = () => make_crystal([[5, 0, 0], [0, 5, 0], [0, 0, 0]], [[`Na`, [0.1, 0.2, 0]], [`Cl`, [0.6, 0.7, 0]]])
    const { host, session, notices } = make_session({
      measure_mode: `edit-atoms`,
      structure: make_singular(),
    })
    const notice = `Cannot edit fractional coordinates: lattice is singular`
    const notice_count = () => notices.filter((msg) => msg === notice).length
    for (let step = 0; step < 10; step++) {
      expect(() => session.move_sites([0], [0.1, 0, 0])).not.toThrow()
      flushSync()
    }
    expect(host.structure?.sites[0].xyz).toStrictEqual([expect.closeTo(1.5, 9), 1, 0])
    expect(host.structure?.sites[0].abc).toStrictEqual([0.1, 0.2, 0])
    expect(notice_count(), `10 drag moves -> 1 notice`).toBe(1)

    expect(() => session.add_atom([2, 2, 0], `O`)).not.toThrow()
    flushSync()
    const added = host.structure?.sites[2]
    expect(added?.species[0].element).toBe(`O`)
    expect(added?.abc, `a new site mirrors xyz`).toStrictEqual([2, 2, 0])
    expect(notice_count()).toBe(1)

    flush_set(host, { selected_sites: [1] })
    expect(session.duplicate_selected()).toBe(true)
    flushSync()
    expect(host.structure?.sites[3]).toMatchObject({ xyz: [3.5, 4, 0.5], abc: [0.6, 0.7, 0] })
    expect(notice_count()).toBe(1)

    // an external load of another singular lattice notifies once more
    flush_set(host, { structure: make_singular() })
    session.move_sites([0], [1, 0, 0])
    flushSync()
    expect(notice_count()).toBe(2)
  })
})

describe(`edit-bonds`, () => {
  const source: StructureBond[] = [{ site_idx_1: 0, site_idx_2: 1, order: 1 }]
  const bound_session = () =>
    make_session({ measure_mode: `edit-bonds`, bonds: structuredClone(source) })
  // Deletes the source bond as one undoable edit
  const remove_source_bond = (session: StructureSession): void => {
    session.push_bond_undo()
    flush_set(session, { removed_bonds: structuredClone(source) })
  }

  it(`deletes a source bond when the bonds prop is unbound: the structure's own bonds are the base`, () => {
    // The binding stays undefined until the first edit (source bonds live on the structure);
    // a delete must merge against structure.properties.bonds, publish [], and undo to the source
    const structure = { ...crystal(), properties: { bonds: structuredClone(source) } }
    const { host, session } = make_session({ measure_mode: `edit-bonds`, structure })
    flushSync()
    expect(host.bonds).toBeUndefined()
    remove_source_bond(session)
    expect(host.bonds).toStrictEqual([])
    expect(session.undo_bond_edit()).toBe(true)
    flushSync()
    expect(host.bonds).toStrictEqual(source)
    expect(session.bond_history.redo_stack).toHaveLength(1)
    // Redo after the edit layer forgot its base must recapture the (now published) source
    expect(session.redo_bond_edit()).toBe(true)
    flushSync()
    expect(host.bonds).toStrictEqual([])
    expect(session.undo_bond_edit()).toBe(true)
    flushSync()
    expect(host.bonds).toStrictEqual(source)
  })

  // out-of-cell sites wrap for display, which shifts their explicit bonds into the wrapped frame
  it(`merges bond edits in the wrapped frame of out-of-cell sites`, () => {
    const out_of_cell = (site_idx_1 = 0, site_idx_2 = 1) => ({
      ...make_crystal(10, [
        { element: `C`, abc: [-0.05, 0.5, 0.5] },
        { element: `C`, abc: [0.05, 0.5, 0.5] },
        { element: `C`, abc: [0.5, 0.5, 0.5] },
      ]),
      properties: { bonds: [{ site_idx_1, site_idx_2, order: 1 as const }] },
    })
    const { host, session } = make_session({
      measure_mode: `edit-bonds`,
      structure: out_of_cell(),
    })
    session.push_bond_undo()
    flush_set(session, { added_bonds: [{ site_idx_1: 1, site_idx_2: 2, order: 1 }] })
    expect(bond_lengths(session.base_structure)).toStrictEqual([1, 4.5])
    flush_set(host, { structure: out_of_cell() })
    expect(bond_lengths(session.base_structure), `stale emitted bonds replaced`).toStrictEqual(
      [1],
    )
    // the drag's re-derived set stays the session's own, so the next load still replaces it
    session.move_sites([1], [-0.6, 0, 0])
    flushSync()
    flush_set(host, { structure: out_of_cell(1, 2) })
    expect(host.bonds).toStrictEqual([{ site_idx_1: 1, site_idx_2: 2, order: 1 }])
  })

  // A trajectory frame wrapping a bonded atom across the a face changes which image its bond
  // reaches: the edits carry over with shifts that name the same bonds (an in-cell bond that now
  // crosses the face, and an explicit image bond kept longer than the minimum image)
  it(`carries bond edits across a frame that wraps a bonded atom`, () => {
    const frame = (abc_1: number, abc_2: number) =>
      make_crystal(10, [
        [`Si`, [0.85, 0.5, 0.5]],
        [`O`, [abc_1, 0.5, 0.5]],
        [`C`, [abc_2, 0.2, 0.5]],
        [`C`, [0.3, 0.2, 0.5]],
      ])
    const { host, session } = make_session({
      measure_mode: `edit-bonds`,
      series_key: `frames`,
      structure: frame(0.99, 0.02),
    })
    session.push_bond_undo()
    session.removed_bonds = [{ site_idx_1: 0, site_idx_2: 1, order: 1 }]
    session.added_bonds = [{ site_idx_1: 2, site_idx_2: 3, order: 1, cell_shift: [1, 0, 0] }]
    flushSync()
    expect(bond_lengths(session.base_structure)).toStrictEqual([12.8])
    flush_set(host, { structure: frame(0.01, 0.98) })
    expect(session.removed_bonds).toStrictEqual([
      { site_idx_1: 0, site_idx_2: 1, order: 1, cell_shift: [1, 0, 0] },
    ])
    // the removal names the 1.6 A Si-O bond across the face, as perception finds it
    const removed = {
      sites: [],
      ...session.normalized_structure,
      properties: { bonds: session.removed_bonds },
    }
    expect(bond_lengths(removed)).toStrictEqual([1.6])
    expect(host.bonds).toStrictEqual([
      { site_idx_1: 2, site_idx_2: 3, order: 1, cell_shift: [2, 0, 0] },
    ])
    expect(bond_lengths(session.base_structure)).toStrictEqual([13.2])
    // a new series drops them
    flush_set(host, { series_key: `other`, structure: frame(0.99, 0.02) })
    expect([session.has_bond_edits, host.bonds]).toStrictEqual([false, undefined])
    // clearing them forgets their frame, so edits written without push_bond_undo name none:
    // the next frame drops them instead of throwing mid-update
    expect(Reflect.get(session, `bond_edit_frame`)).toBeUndefined()
    session.removed_bonds = [{ site_idx_1: 0, site_idx_2: 1, order: 1 }]
    flush_set(host, { structure: frame(0.01, 0.98) })
    expect(session.has_bond_edits).toBe(false)
  })

  // an undone bond edit hands the source back out as the session's own set; an atom delete or
  // undo rewriting it must keep it recognizable, or the next file draws the previous one's bonds
  it.each([`delete`, `undo`] as const)(
    `the next load replaces the session's own bonds after an atom %s`,
    (how) => {
      const with_bonds = (atoms: number, bonds: StructureBond[]) => ({
        ...crystal(atoms),
        properties: { bonds },
      })
      const { host, session } = make_session({
        measure_mode: `edit-bonds`,
        structure: with_bonds(4, [
          ...structuredClone(source),
          { site_idx_1: 1, site_idx_2: 2, order: 1 },
        ]),
      })
      flushSync()
      remove_source_bond(session)
      expect(session.undo_bond_edit()).toBe(true)
      flush_set(host, { measure_mode: `edit-atoms` })
      if (how === `delete`) {
        flush_set(host, { selected_sites: [3] })
        expect(session.delete_selected()).toBe(true)
      } else {
        const own_bonds = session.normalized_structure?.properties?.bonds
        session.add_atom([1, 1, 1], `H`)
        // history keeps the session's own set as built, not a copy read back through the binding
        expect(session.history.undo_stack.at(-1)?.bonds).toBe(own_bonds)
        flushSync()
        expect(session.undo()).toBe(true)
      }
      flushSync()
      const next_bonds: StructureBond[] = [{ site_idx_1: 3, site_idx_2: 4, order: 2 }]
      flush_set(host, { structure: with_bonds(5, next_bonds) })
      expect(host.bonds).toStrictEqual(next_bonds)
      expect(session.base_structure?.properties?.bonds).toStrictEqual(next_bonds)
    },
  )

  it(`a caller swapping the source bonds after an undo clears the redo history too`, () => {
    // undo leaves has_bond_edits false and the undo stack empty, with the undone edit on the
    // redo stack; redoing it onto a different source set would corrupt the new bonds
    const { host, session } = bound_session()
    remove_source_bond(session)
    expect(host.bonds).toStrictEqual([])
    expect(session.undo_bond_edit()).toBe(true)
    flushSync()
    expect(session.bond_history.redo_stack).toHaveLength(1)
    flush_set(host, { bonds: [{ site_idx_1: 0, site_idx_2: 1, order: 2 }] })
    expect(session.bond_history.redo_stack).toHaveLength(0)
    expect(session.redo_bond_edit()).toBe(false)
    expect(host.bonds).toStrictEqual([{ site_idx_1: 0, site_idx_2: 1, order: 2 }])
  })

  it(`publishes merged bonds, undoes through snapshots and restores the source when edits end`, () => {
    const { host, session } = bound_session()
    session.push_bond_undo()
    flush_set(session, { added_bonds: [{ site_idx_1: 1, site_idx_2: 2, order: 2 }] })
    expect(host.bonds).toHaveLength(2)
    remove_source_bond(session)
    expect(host.bonds).toStrictEqual([{ site_idx_1: 1, site_idx_2: 2, order: 2 }])
    expect(session.undo_bond_edit()).toBe(true)
    flushSync()
    expect(host.bonds).toHaveLength(2)
    expect(session.bond_history.redo_stack).toHaveLength(1)
    expect(session.undo_bond_edit()).toBe(true)
    flushSync()
    expect(session.has_bond_edits).toBe(false)
    expect(host.bonds, `source bonds restored`).toStrictEqual(source)
    expect(session.undo_bond_edit()).toBe(false)
    // the restored set is still the caller's, so an edit-atoms change keeps it
    session.add_atom([1, 1, 1], `H`)
    flushSync()
    expect(host.bonds, `caller's bonds survive`).toStrictEqual(source)
  })

  it(`drops the edit layer when the structure, a transform or the source bonds change`, () => {
    const { host, session } = make_session({ measure_mode: `edit-bonds` })
    const edit = (): void => {
      session.push_bond_undo()
      flush_set(session, { added_bonds: [{ site_idx_1: 0, site_idx_2: 2, order: 1 }] })
      expect(host.bonds).toHaveLength(1)
    }
    edit()
    flush_set(host, { show_image_atoms: true })
    expect(session.has_bond_edits).toBe(false)
    expect(host.bonds, `transform restores the (empty) source`).toBeUndefined()
    flush_set(host, { show_image_atoms: false })
    edit()
    flush_set(host, { bonds: [{ site_idx_1: 1, site_idx_2: 2, order: 3 }] })
    expect(session.has_bond_edits, `caller replaced the source`).toBe(false)
    expect(session.bond_history.undo_stack).toHaveLength(0)
  })
})

describe(`panes`, () => {
  it(`tracks moved panes, resets all cameras and collapses side-pane state`, () => {
    const { session } = make_session()
    session.report_pane_moved(0, true)
    session.report_pane_moved(2, true)
    expect(session.any_camera_moved).toBe(true)
    session.active_pane_idx = 2
    session.collapse_to_primary_pane()
    expect(session.active_pane_idx).toBe(0)
    expect(session.any_camera_moved, `primary still moved`).toBe(true)
    session.reset_all_cameras()
    expect(session.reset_token).toBe(1)
    expect(session.any_camera_moved).toBe(false)
  })
})
