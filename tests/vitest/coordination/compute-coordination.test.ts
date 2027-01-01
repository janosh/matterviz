// to_structure_entries and its two types are imported from the package ROOT on purpose: they
// are the headline prop type of CoordinationBarPlot and BondAnglePlot, and the rest of
// #lib/plot/core is deliberately not published.
import { highlight_site_union, to_structure_entries } from '#lib/plot/core/structure-input.ts'
import { element_by_symbol } from '#lib/element/data.ts'
import type { StructureEntry, StructureInput } from '#lib'
import {
  compute_coordination_nums,
  coordination_bar_sites,
  coordination_data,
  coordination_vs_cutoff,
} from '#lib/coordination/compute-coordination.ts'
import * as calc_module from '#lib/coordination/compute-coordination.ts'
import CoordinationBarPlot from '#lib/coordination/CoordinationBarPlot.svelte'
import CoordinationCutoffPlot from '#lib/coordination/CoordinationCutoffPlot.svelte'
import { make_supercell } from '#lib/structure/supercell.ts'
import { colors } from '#lib/state.svelte.ts'
import { tick } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { bind_props, create_drop_event, mount_sized } from '../setup.ts'
import { BAD_ROW_CIF, make_crystal, make_molecule, make_rocksalt } from '../test-fixtures.ts'

// Simple cubic structure (NaCl-like)
const simple_cubic = make_crystal(5, [
  [`Na`, [0, 0, 0], 1],
  [`Cl`, [0.5, 0.5, 0.5], -1],
  [`Na`, [0.5, 0, 0], 1],
  { element: `Cl`, abc: [0, 0.5, 0.5], oxidation_state: -1 },
])
// Water, so a lattice-less molecule exercises the single-structure input shape (O-H 0.958 Å)
const water = make_molecule([
  [`O`, [5, 5, 5]],
  [`H`, [5.757, 5.587, 5]],
  [`H`, [4.243, 5.587, 5]],
])
// Na-Cl pair whose Cl sits at a NaN position, which neighbor_query rejects
const with_nan_site = () => {
  const broken = make_crystal(5, [
    [`Na`, [0, 0, 0]],
    [`Cl`, [0.5, 0.5, 0.5]],
  ])
  broken.sites[1].xyz = [NaN, 0, 0]
  return broken
}

// oxfmt-ignore
test.each([
  [`lone crystal`, simple_cubic, [`Structure`]],
  // detected by its `sites` array, not is_crystal(): a lattice-less molecule used to be read
  // as a Record of structures, which then blew up on Object.entries of its sites array
  [`lone lattice-less molecule`, water, [`Structure`]],
  [`record`, { cubic: simple_cubic, water }, [`cubic`, `water`]],
  [`record with per-entry color`, { cubic: { structure: simple_cubic, color: `#f00` } }, [`cubic`]],
  [`entry array`, [{ label: `cubic`, structure: simple_cubic }], [`cubic`]],
])(`to_structure_entries labels a %s`, (_name, input: StructureInput, labels) => {
  const entries: StructureEntry[] = to_structure_entries(input)
  expect(entries.map((entry) => entry.label)).toStrictEqual(labels)
  expect(entries.every((entry) => entry.structure.sites.length > 0)).toBe(true)
})

test.each([
  [undefined, []],
  [{ site_indices: [3, 1] }, [3, 1]],
  [{ site_indices: [3, 1], neighbor_indices: [1, 4, 4] }, [3, 1, 4]],
])(`highlight_site_union(%o) = %o`, (highlight, expected) => {
  expect(highlight_site_union(highlight)).toStrictEqual(expected)
})

describe(`coordination_bar_sites`, () => {
  // Every rocksalt ion is CN 6: Na on sites 0-3, Cl on 4-7
  const entries = [
    { label: `small`, structure: make_rocksalt() },
    { label: `large`, structure: make_rocksalt(6) },
  ].map((entry) => ({ ...entry, data: compute_coordination_nums(entry.structure) }))
  const all_sites = [0, 1, 2, 3, 4, 5, 6, 7]
  const both = [`small`, `large`]

  test.each<[string, Parameters<typeof coordination_bar_sites>[1], string[], number[]]>([
    [`combined`, { coordination_num: 6 }, both, all_sites],
    [`by_element`, { coordination_num: 6, element: `Cl` }, both, [4, 5, 6, 7]],
    [`by_structure`, { coordination_num: 6, structure_label: `large` }, [`large`], all_sites],
    [`CN no site has`, { coordination_num: 4 }, both, []],
  ])(`%s`, (_name, key, labels, site_indices) => {
    expect(coordination_bar_sites(entries, key)).toMatchObject(
      labels.map((label) => ({ label, site_indices })),
    )
  })
})

describe(`compute_coordination_nums`, () => {
  // Rocksalt: every ion is octahedrally coordinated by 6 counter-ions. Bonded as a finite
  // box a conventional-cell ion only sees the 3 partners inside it; the default (the
  // lattice's pbc, what the bar plot and the 3D viewer use) bonds across the faces too.
  test(`rocksalt gives CN 6 with counter-ion neighbours across periodic boundaries`, () => {
    const rocksalt = make_rocksalt()
    const bare = compute_coordination_nums(rocksalt, { pbc: [false, false, false] })
    expect(bare.coordination_nums).toStrictEqual(Array(8).fill(3))

    const { coordination_nums, cn_histogram, cn_histogram_by_element } =
      compute_coordination_nums(rocksalt)
    expect(coordination_nums).toStrictEqual(Array(8).fill(6))
    expect([...cn_histogram]).toStrictEqual([[6, 8]])
    expect(
      [...cn_histogram_by_element].map(([element, hist]) => [element, [...hist]]),
    ).toStrictEqual([
      [`Na`, [[6, 4]]],
      [`Cl`, [[6, 4]]],
    ])
  })

  test(`atoms 50 Å apart get CN 0`, () => {
    const isolated_atoms = make_crystal(
      100,
      [
        [`H`, [0, 0, 0]],
        [`He`, [0.5, 0.5, 0.5]],
      ],
      { pbc: [false, false, false] },
    )

    // With atoms 50 Å apart, no bonds should form with default electroneg_ratio strategy
    const result = compute_coordination_nums(isolated_atoms, { strategy: `electroneg_ratio` })
    expect(result.coordination_nums).toStrictEqual([0, 0])
    expect(result.cn_histogram.get(0)).toBe(2)
  })

  // A site bonded to its own periodic image counts that image as a neighbour from both
  // directions: in a one-atom simple cubic cell the six images are the whole shell.
  test(`one-atom cell counts each of its own images as a neighbour`, () => {
    const radius = element_by_symbol.get(`Po`)?.covalent_radius ?? 0
    const polonium = make_crystal(2 * radius, [[`Po`, [0, 0, 0]]])
    const { coordination_nums, cn_histogram, cn_histogram_by_element } =
      compute_coordination_nums(polonium)
    expect(coordination_nums).toStrictEqual([6])
    expect([...cn_histogram]).toStrictEqual([[6, 1]])
    expect(
      [...cn_histogram_by_element].map(([element, hist]) => [element, [...hist]]),
    ).toStrictEqual([[`Po`, [[6, 1]]]])
    // a slab under an explicit pbc override loses the two vacuum-axis images
    expect(
      compute_coordination_nums(polonium, { pbc: [true, true, false] }).coordination_nums,
    ).toStrictEqual([4])
  })

  test(`buckets disordered sites by majority element, not species[0]`, () => {
    const struct = make_crystal(3, [
      [`Cl`, [0, 0, 0]],
      [`O`, [0.5, 0.5, 0.5]],
    ])
    // Disordered site whose minority species (Na) is listed first
    struct.sites[0].species = [
      { element: `Na`, occu: 0.3 },
      { element: `Cl`, occu: 0.7 },
    ]
    const result = compute_coordination_nums(struct)
    // Minority element must NOT create its own bucket for the disordered site
    expect([...result.cn_histogram_by_element.keys()]).toStrictEqual([`Cl`, `O`])
  })

  // neighbor_query rejects a non-finite position; the wrapper must let that through rather
  // than hand the plot a histogram computed from garbage
  test(`throws on a NaN site position`, () => {
    expect(() => compute_coordination_nums(with_nan_site())).toThrow(/non-finite position/)
  })
})

describe(`coordination_vs_cutoff`, () => {
  // Rocksalt shells around every ion: 6 counter-ions at a/2, 12 like ions at a/sqrt2, 8
  // counter-ions at a sqrt3/2
  const lattice_const = 5.64
  const shells = [0.5, Math.SQRT1_2, Math.sqrt(3) / 2].map((frac) => frac * lattice_const)

  test(`counts cumulative shells per cutoff in the order given`, () => {
    const cutoffs = [shells[2] + 0.01, 0, shells[0] - 0.01, shells[0] + 0.01, shells[1] + 0.01]
    const rows = coordination_vs_cutoff(make_rocksalt(lattice_const), cutoffs)
    expect(rows).toStrictEqual(Array.from({ length: 8 }, () => [26, 0, 0, 6, 18]))
    // a cutoff typed as the shell distance takes the whole shell, alone or among others
    expect(coordination_vs_cutoff(make_rocksalt(lattice_const), [shells[0]])[0]).toStrictEqual(
      [6],
    )
    // a numeric strategy is the one-cutoff case, for every site
    const at_shell = compute_coordination_nums(make_rocksalt(lattice_const), {
      strategy: shells[0] + 0.01,
    })
    expect(at_shell.coordination_nums).toStrictEqual(Array(8).fill(6))
    expect([...at_shell.cn_histogram]).toStrictEqual([[6, 8]])
    // which no length below zero is
    for (const strategy of [-1, NaN]) {
      expect(() =>
        compute_coordination_nums(make_rocksalt(lattice_const), { strategy }),
      ).toThrow(`can't be negative, got ${strategy}`)
    }
  })

  // the half of a shell whose images round a few ulps long used to fall out of the query
  test.each([2.5, 3.1, 4.2, 5.64, 7.77])(`simple cubic a=%s at cutoff a has CN 6`, (len) => {
    const cubic = make_crystal(len, [[`Po`, [0, 0, 0]]])
    expect(coordination_vs_cutoff(cubic, [len])).toStrictEqual([[6]])
    expect(
      compute_coordination_nums(cubic, { strategy: len }).coordination_nums,
    ).toStrictEqual([6])
  })

  // The O shortened the metallic reference shell of every copy of the Li it bonds to, so
  // Li at any distance came out with CN 0. Beyond 5.5 Å (O-Li plus Li-Li) nothing changes.
  test(`an atom added to a supercell leaves the coordination of distant atoms alone`, () => {
    const lithium = make_crystal(3.44, [
      [`Li`, [0, 0, 0]],
      [`Li`, [0.5, 0.5, 0.5]],
    ])
    const supercell = make_supercell(lithium, 4)
    const oxygen = make_crystal(4 * 3.44, [[`O`, [0.125, 0.125, 0]]]).sites[0]
    const { coordination_nums } = compute_coordination_nums({
      ...supercell,
      sites: [...supercell.sites, oxygen],
    })
    const distant = supercell.sites.flatMap(({ abc }, idx) => {
      const deltas = abc.map((coord, axis) => coord - oxygen.abc[axis])
      const dist = 4 * 3.44 * Math.hypot(...deltas.map((delta) => delta - Math.round(delta)))
      return dist > 5.5 ? [coordination_nums[idx]] : []
    })
    expect(distant.length).toBeGreaterThan(50)
    expect(new Set(distant)).toStrictEqual(new Set([8])) // bcc
  })

  test(`coincident duplicate sites are not neighbors at any cutoff`, () => {
    const doubled = make_crystal(3, [
      [`Po`, [0, 0, 0]],
      [`Po`, [0, 0, 0]],
    ])
    expect(coordination_vs_cutoff(doubled, [0, 1, 3])).toStrictEqual([
      [0, 0, 12],
      [0, 0, 12],
    ])
  })

  test(`split partial sites at one position are one neighbor and not each other's`, () => {
    const split = make_crystal(4, [
      [`Fe`, [0, 0, 0]],
      [`Ni`, [0, 0, 0]],
      [`O`, [0.5, 0.5, 0.5]],
    ])
    split.sites[0].species = [{ element: `Fe`, occu: 0.5, oxidation_state: 0 }]
    split.sites[1].species = [{ element: `Ni`, occu: 0.5, oxidation_state: 0 }]
    // O at the body centre sees the corner atom's 8 images once each; each corner half sees 8 O
    // images plus its own 6 nearest images at a = 4 Å, never its partner at distance 0
    const rows = coordination_vs_cutoff(split, [3.5, 4.01])
    expect(rows).toStrictEqual([
      [8, 14],
      [8, 14],
      [8, 14],
    ])
  })

  test.each([[[-1]], [[Number.NaN]], [[1, Number.POSITIVE_INFINITY]]])(
    `rejects cutoffs %j`,
    (cutoffs) => {
      expect(() => coordination_vs_cutoff(make_rocksalt(), cutoffs)).toThrow(
        /finite and non-negative/,
      )
    },
  )

  test(`coordination_data validates precomputed numbers against the sites`, () => {
    expect(coordination_data(simple_cubic, [6, 6, 6, 6]).cn_histogram).toStrictEqual(
      new Map([[6, 4]]),
    )
    expect(() => coordination_data(simple_cubic, [6, 6])).toThrow(
      /2 coordination numbers for 4/,
    )
    expect(() => coordination_data(simple_cubic, [6, 6, 6, 1.5])).toThrow(
      /non-negative integers/,
    )
  })
})

// Mounting BarPlot in happy-dom costs seconds, so every case here earns its mount
describe(`CoordinationBarPlot`, () => {
  const mount_plot = (props: Record<string, unknown>) =>
    mount_sized(CoordinationBarPlot, props, {
      selector: `.bar-plot, .status-message, section`,
    })

  // Input shapes are covered by the to_structure_entries table above
  test(`renders coordination bars for a lattice-less molecule`, async () => {
    const root = await mount_plot({ structures: water })
    expect(root.querySelector(`svg`)).toBeInstanceOf(SVGSVGElement)
    expect(root.textContent).toContain(`Coordination Number`)
    expect(root.textContent).toContain(`Count`)
  })

  // Every split mode partitions the same sites: by element across structures, by structure,
  // or all in one series
  test.each([
    [`by_element`, `element`],
    [`by_structure`, `structure_label`],
    [`none`, undefined],
  ] as const)(`split_mode=%s bars count every site once`, async (split_mode, key) => {
    const structures = { cubic: simple_cubic, salt: make_rocksalt(), water }
    const expected = new Map<string, number>()
    for (const [structure_label, structure] of Object.entries(structures)) {
      const { coordination_nums } = compute_coordination_nums(structure)
      for (const [idx, site] of structure.sites.entries()) {
        const series = { element: site.species[0].element, structure_label }
        const bar = `${key ? series[key] : `all`}: ${coordination_nums[idx]}`
        expected.set(bar, (expected.get(bar) ?? 0) + 1)
      }
    }
    const on_bar_change = vi.fn()
    const root = await mount_plot({ structures, split_mode, on_bar_change })
    for (const bar of root.querySelectorAll(`path[role="button"]`))
      bar.dispatchEvent(new MouseEvent(`mousemove`, { bubbles: true }))
    const shown = on_bar_change.mock.calls.flatMap(([bar]) =>
      bar?.y ? [[`${key ? bar.metadata[key] : `all`}: ${bar.x}`, bar.y] as const] : [],
    )
    // a bar drawn twice would overwrite itself in the Map
    expect(shown).toHaveLength(expected.size)
    expect(new Map(shown)).toStrictEqual(expected)
    expect(expected.size).toBeGreaterThan(key ? 3 : 2)
  })

  // Drops open through open_material: bars plus a parse-warning notice named by file, unless
  // drops are off or the host's on_file_drop takes the raw file
  test.each([
    [true, `Drag and drop structure files`, false],
    [true, `Drag and drop structure files`, true],
    [false, `No coordination data to display`, false],
  ])(
    `allow_file_drop=%s shows %s when empty (host on_file_drop=%s)`,
    async (allow_file_drop, message, intercept) => {
      const on_file_drop = intercept ? vi.fn() : undefined
      const on_entries = vi.fn<(entries: { label: string }[]) => void>()
      const calc_spy = vi.spyOn(calc_module, `compute_coordination_nums`)
      const root = await mount_plot({
        structures: {},
        allow_file_drop,
        on_file_drop,
        on_entries,
      })
      expect(root.textContent).toContain(message)
      // the mount target: the plot and its notices replace the empty-state root
      const container = root.closest(`body > div`)
      const file = new File([BAD_ROW_CIF], `si.cif`)
      root.dispatchEvent(create_drop_event(file))
      if (on_file_drop) {
        await vi.waitFor(() =>
          expect(on_file_drop).toHaveBeenCalledWith(BAD_ROW_CIF, `si.cif`, {
            source_filename: `si.cif`,
            file,
          }),
        )
      } else if (allow_file_drop) {
        await vi.waitFor(() =>
          expect(container?.querySelector(`svg`)).toBeInstanceOf(SVGSVGElement),
        )
        expect(container?.querySelector(`.status-message.warning`)?.textContent).toMatch(
          /1 parse warning: si\.cif: CIF: skipped 1 atom-site row/,
        )
        // the dropped structure is analysed as plain data: a $state proxy (which structuredClone
        // rejects) made every site read of the neighbor search go through proxy traps
        const [[dropped]] = calc_spy.mock.calls
        expect(() => structuredClone(dropped.sites)).not.toThrow()
        // one more file searches that file alone: the first one's result is memoized
        expect(calc_spy).toHaveBeenCalledTimes(1)
        container?.querySelector(`.bar-plot`)?.dispatchEvent(create_drop_event(file))
        await vi.waitFor(() => expect(calc_spy).toHaveBeenCalledTimes(2))
        expect(calc_spy.mock.calls[1][0]).not.toBe(dropped)
        // newest first, the earlier drop keeping its label
        const labels = on_entries.mock.lastCall?.[0].map(({ label }) => label)
        expect(labels).toStrictEqual([`si.cif (2)`, `si.cif`])
        return
      }
      await tick()
      expect(container?.querySelector(`svg`)).toBeNull()
      expect(root.textContent).toContain(message)
    },
  )

  // neighbor_query throws on a non-finite position; an unguarded compute derived would take
  // the whole render down with it. The healthy structure next to it must still plot.
  test(`reports a NaN site as an error and keeps plotting the other structures`, async () => {
    const broken = with_nan_site()
    // read from a caller's bind:error_msg (a plain object does not re-render the notice)
    const bound = { error_msg: undefined as string | undefined }
    const container = (
      await mount_plot(bind_props({ structures: { cubic: simple_cubic, broken } }, bound))
    ).parentElement
    await tick()
    expect(bound.error_msg).toMatch(/^broken: .*non-finite position/)
    expect(container?.querySelector(`svg`)).toBeInstanceOf(SVGSVGElement)
  })

  // structure labels carry formula markup (as in their legend entries): the tooltip prefix
  // renders it rather than printing the tags. Two entries of one label (two dropped files of
  // one name) stay two series, the second relabelled, each highlighting its own sites; the
  // relabel skips a label in use (it merged with the `(2)` entry's series)
  test(`by_structure keeps same-label entries apart and renders label subscripts`, async () => {
    const label = `Na<sub>2</sub>Cl`
    const salt = make_rocksalt()
    const on_sites_hover = vi.fn()
    const root = await mount_plot({
      structures: [
        { label, structure: simple_cubic },
        { label: `${label} (2)`, structure: simple_cubic },
        { label, structure: salt },
      ],
      split_mode: `by_structure`,
      on_sites_hover,
    })
    const bars = [...root.querySelectorAll(`path[role="button"]`)]
    // simple_cubic has CN 4 and CN 6 sites, rocksalt only CN 6 ones: 2 + 2 + 1 nonzero bars
    expect(bars).toHaveLength(5)
    bars.at(-1)?.dispatchEvent(new MouseEvent(`mousemove`, { bubbles: true }))
    await tick()
    const tooltip = document.querySelector(`.plot-tooltip`)
    expect(tooltip?.textContent).toMatch(/^\s*Na2Cl \(3\)\s+—/)
    expect(tooltip?.querySelector(`sub`)?.textContent).toBe(`2`)
    expect(on_sites_hover).toHaveBeenLastCalledWith([
      { label: `${label} (3)`, structure: salt, site_indices: [0, 1, 2, 3, 4, 5, 6, 7] },
    ])
  })

  // Series identity (element here, triplet in BondAnglePlot) reaches the tooltip as string
  // metadata that StructureBarPlot turns into a `value —` prefix. Both wrappers rely on the
  // shell for it, so nothing in either component would notice if the prefix disappeared.
  // with_bar_change=false: on_sites_hover alone must still be wired to bar hover
  test.each([true, false])(
    `tooltip prefixes the bar's string metadata and reports its sites (on_bar_change=%s)`,
    async (with_bar_change) => {
      const [on_sites_hover, on_bar_change] = [vi.fn(), vi.fn()]
      const root = await mount_plot({
        structures: simple_cubic,
        on_sites_hover,
        ...(with_bar_change && { on_bar_change }),
      })
      const bar = root.querySelector(`path[role="button"]`)
      expect(bar).toBeInstanceOf(SVGPathElement)
      bar?.dispatchEvent(new MouseEvent(`mousemove`, { bubbles: true }))
      bar?.dispatchEvent(new MouseEvent(`mousemove`, { bubbles: true }))
      await tick()
      expect(on_sites_hover).toHaveBeenCalledOnce()
      // on_sites_hover wraps a caller's own on_bar_change instead of replacing it
      expect(on_bar_change).toHaveBeenCalledTimes(with_bar_change ? 1 : 0)
      const tooltip = document.querySelector(`.plot-tooltip`)?.textContent ?? ``
      const { element, cn } =
        /^\s*(?<element>Cl|Na)\s+—[\s\S]*Coordination Number:\s*(?<cn>\d+)/.exec(tooltip)
          ?.groups ?? {}
      const { coordination_nums } = compute_coordination_nums(simple_cubic)
      const expected = simple_cubic.sites.flatMap(({ species }, idx) =>
        species[0].element === element && coordination_nums[idx] === Number(cn) ? [idx] : [],
      )
      expect(expected.length).toBeGreaterThan(0)
      expect(on_sites_hover).toHaveBeenLastCalledWith([
        { label: `Structure`, structure: simple_cubic, site_indices: expected },
      ])
      bar?.dispatchEvent(new MouseEvent(`mouseleave`))
      expect(on_sites_hover).toHaveBeenLastCalledWith(null)
    },
  )

  // Precomputed numbers (another library's) replace the bonding search for their structure;
  // labels naming no structure and lengths not matching the sites are reported
  test(`coordination_nums replace the search and report mismatches`, async () => {
    const calc_spy = vi.spyOn(calc_module, `compute_coordination_nums`)
    const root = await mount_plot({
      structures: { cubic: simple_cubic, other: make_rocksalt() },
      coordination_nums: { cubic: [4, 4, 5, 5], other: [1], ghost: [1] },
      split_mode: `none`,
    })
    await tick()
    expect(calc_spy).not.toHaveBeenCalled()
    const container = root.parentElement
    expect(container?.textContent).toMatch(/other: got 1 coordination numbers for 8 sites/)
    expect(container?.textContent).toMatch(/coordination_nums for unknown structures: ghost/)
    // a record leaving a structure out is reported, not filled in by the bonding search,
    // also for a label an Object.prototype key shadows
    const partial = (
      await mount_plot({
        structures: { cubic: simple_cubic, constructor: make_rocksalt() },
        coordination_nums: { cubic: [4, 4, 5, 5] },
      })
    ).parentElement
    await tick()
    expect(calc_spy).not.toHaveBeenCalled()
    expect(partial?.textContent).toMatch(/constructor: coordination_nums has no entry/)
    expect(container?.querySelector(`svg`)).toBeInstanceOf(SVGSVGElement)
  })

  // horizontal puts the CN on y: the tooltip names it by the caller's y_axis label
  test(`a numeric strategy counts neighbors within that radius`, async () => {
    const root = await mount_plot({
      structures: make_rocksalt(),
      strategy: 3,
      split_mode: `none`,
      orientation: `horizontal`,
      y_axis: { label: `CN` },
    })
    root
      .querySelector(`path[role="button"]`)
      ?.dispatchEvent(new MouseEvent(`mousemove`, { bubbles: true }))
    await tick()
    const tooltip = document.querySelector(`.plot-tooltip`)?.textContent
    expect(tooltip).toMatch(/CN:\s*6[\s\S]*Count:\s*8/)
    expect(tooltip).not.toContain(`Coordination Number`)
  })

  test(`by_element bars take element colors, overrides and symbol labels`, async () => {
    const root = await mount_plot({
      structures: simple_cubic,
      element_colors: { Na: `rgb(1, 2, 3)` },
      annotate_bars: true,
    })
    const fills = [...root.querySelectorAll(`path[role="button"]`)].map((bar) =>
      bar.getAttribute(`fill`),
    )
    expect(fills).toContain(`rgb(1, 2, 3)`)
    // the other element keeps its scheme color, not a palette one
    expect(fills).toContain(colors.element.Cl)
    const labels = [...root.querySelectorAll(`text`)].map((node) => node.textContent?.trim())
    expect(labels).toStrictEqual(expect.arrayContaining([`Na`, `Cl`]))
  })
})

describe(`CoordinationCutoffPlot`, () => {
  const mount_plot = (props: Record<string, unknown>) =>
    mount_sized(CoordinationCutoffPlot, props, { selector: `.scatter, .status-message` })

  test(`draws one line per structure and element, grouped by structure`, async () => {
    const root = await mount_plot({
      structures: { rocksalt: make_rocksalt(), cubic: simple_cubic },
      cutoff_range: [1, 4.5],
      n_points: 8,
    })
    expect(root.textContent).toContain(`Cutoff Distance`)
    // Na and Cl in each of the two structures, the second one dashed
    const lines = [...root.querySelectorAll(`path[fill="none"][stroke-width="2"]`)]
    expect(lines.map((line) => line.getAttribute(`stroke-dasharray`))).toStrictEqual([
      null,
      null,
      `6 3`,
      `6 3`,
    ])
  })

  // rocksalt: every ion has 6 counter-ions at 2.82 Å and 12 like ions at 3.99 Å, so the
  // mean count of both elements steps 0 -> 6 -> 18 across the cutoffs
  test(`plots each element's mean count per cutoff`, async () => {
    const root = await mount_plot({
      structures: make_rocksalt(),
      cutoff_range: [2, 4],
      n_points: 3,
    })
    const lines = [...root.querySelectorAll(`path[fill="none"][stroke-width="2"]`)]
    expect(lines).toHaveLength(2)
    // y pixel of each line's three vertices: the M point and each Bézier segment's end point
    const ys = lines.map((line) => {
      const pairs = [
        ...(line.getAttribute(`d`) ?? ``).matchAll(/(?<px>-?[\d.]+),(?<py>-?[\d.]+)/g),
      ]
      return pairs.filter((_, idx) => idx % 3 === 0).map((pair) => Number(pair.groups?.py))
    })
    expect(ys[0]).toStrictEqual(ys[1])
    const [y_0, y_6, y_18] = ys[0]
    // path coordinates carry 3 decimals of a ~230 px span
    expect((y_0 - y_6) / (y_0 - y_18)).toBeCloseTo(6 / 18, 4)
  })

  test(`keeps two dropped files of one name apart`, async () => {
    const root = await mount_plot({ structures: {} })
    const container = root.closest(`body > div`)
    const groups = () =>
      [...(container?.querySelectorAll(`.legend-group-header`) ?? [])].map((header) =>
        header.textContent?.trim(),
      )
    const file = new File([BAD_ROW_CIF], `si.cif`)
    root.dispatchEvent(create_drop_event(file))
    await vi.waitFor(() => expect(container?.querySelector(`.scatter`)).not.toBeNull())
    container?.querySelector(`.scatter`)?.dispatchEvent(create_drop_event(file))
    await vi.waitFor(() =>
      expect(groups()).toStrictEqual([
        expect.stringContaining(`si.cif`),
        expect.stringContaining(`si.cif (2)`),
      ]),
    )
  })

  test.each([
    [{ n_points: 0 }, /n_points must be a positive integer, got 0/],
    [{ cutoff_range: [3, 1] }, /cutoff_range must be \[min, max\]/],
  ])(`reports invalid %j`, async (props, message) => {
    const root = await mount_plot({ structures: make_rocksalt(), ...props })
    // the mount target: the empty-state message and the error notice are both in it
    await vi.waitFor(() => expect(root.closest(`body > div`)?.textContent).toMatch(message))
  })

  // the plain-text notice names a structure by its label's text, not its markup
  test(`reports a structure the neighbor search rejects`, async () => {
    const root = await mount_plot({
      structures: { '<i>broken</i>': with_nan_site(), cubic: simple_cubic },
    })
    await tick()
    const notice = root.parentElement?.querySelector(`.status-message.error`)?.textContent
    expect(notice).toMatch(/^broken: .*non-finite position/)
  })
})
