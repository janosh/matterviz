import type { ElementSymbol } from '#lib/element/index.ts'
import { sorted_numbers, type Vec3 } from '#lib/math.ts'
import type { Crystal } from '#lib/structure/index.ts'
import { electroneg_ratio } from '#lib/structure/bonding.ts'
import {
  has_disordered_sites,
  order_disordered_structure,
} from '#lib/structure/order-disorder.ts'
import { compute_polyhedra } from '#lib/structure/polyhedra.ts'
import { make_supercell } from '#lib/structure/supercell.ts'
import StructureControls from '#lib/structure/StructureControls.svelte'
import { tick } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { type_into, mount_in_test, query } from '../setup.ts'
import { make_crystal, make_srtio3 } from '../test-fixtures.ts'

type SpeciesInput = [ElementSymbol, number, number?] // element, occu, oxidation state

// Cubic 4 Å crystal whose sites hold the given (possibly partial) species
const crystal = (sites: [SpeciesInput[], Vec3][]): Crystal => {
  const base = make_crystal(
    4,
    sites.map(([species, abc]) => ({ element: species[0]?.[0] ?? `X`, abc })),
  )
  for (const [idx, [entries]] of sites.entries())
    base.sites[idx].species = entries.map(([element, occu, oxidation_state]) => ({
      element,
      occu,
      oxidation_state,
    }))
  return base
}

// Sites per species key (element plus oxidation state) of an ordered structure
const species_counts = ({ sites }: Crystal): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const { species } of sites) {
    expect(species).toHaveLength(1)
    expect(species[0].occu).toBe(1)
    const key = `${species[0].element}${species[0].oxidation_state ?? ``}`
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

const origin: Vec3 = [0, 0, 0]
const center: Vec3 = [0.5, 0.5, 0.5]
const single_site = (...species: SpeciesInput[]) => crystal([[species, origin]])
const half: SpeciesInput[] = ([`Fe`, `Ni`] as const).map((el) => [el, 0.5])
const fe_ni = single_site(...half)
const thirds: SpeciesInput[] = ([`Fe`, `Co`, `Ni`] as const).map((el) => [el, 1 / 3])

describe(`order_disordered_structure`, () => {
  // oxfmt-ignore
  test.each([
    { name: `50/50 site`, sites: [[half, origin]], scaling: `2x2x2`, counts: { Fe: 4, Ni: 4 }, n_vacancies: 0 },
    { name: `three-element thirds`, sites: [[thirds, origin]], scaling: `3x1x1`, counts: { Fe: 1, Co: 1, Ni: 1 }, n_vacancies: 0 },
    // targets 1.5/0.9/0.6: floors leave 2 images for the larger remainders (Co, Ni)
    { name: `three-element 0.5/0.3/0.2`, sites: [[[[`Fe`, 0.5], [`Co`, 0.3], [`Ni`, 0.2]], origin]], scaling: `3x1x1`, counts: { Fe: 1, Co: 1, Ni: 1 }, n_vacancies: 0 },
    { name: `half-vacant site beside an ordered one`, sites: [[[[`Li`, 0.5]], origin], [[[`O`, 1]], center]], scaling: `2x2x2`, counts: { Li: 4, O: 8 }, n_vacancies: 4 },
    { name: `quarter vacancy`, sites: [[[[`Li`, 0.75]], origin]], scaling: `2x2x2`, counts: { Li: 6 }, n_vacancies: 2 },
    // 3 x 0.333 sums to 0.999, within OCCUPANCY_TOL of full, so no image is left vacant
    { name: `near-full sum normalized`, sites: [[[[`Fe`, 0.333], [`Co`, 0.333], [`Ni`, 0.333]], origin]], scaling: `3x3x3`, counts: { Fe: 9, Co: 9, Ni: 9 }, n_vacancies: 0 },
    { name: `mixed valence charge-ordered`, sites: [[[[`Fe`, 0.5, 2], [`Fe`, 0.5, 3]], origin]], scaling: `2x2x1`, counts: { Fe2: 2, Fe3: 2 }, n_vacancies: 0 },
    { name: `split partial sites grouped`, sites: [[[[`Fe`, 0.5]], origin], [[[`Ni`, 0.25]], origin]], scaling: `2x2x2`, counts: { Fe: 4, Ni: 2 }, n_vacancies: 2 },
    // a mixed site co-located with a single-element one is one group, never stacked atoms
    { name: `mixed and single-element sites at one position grouped`, sites: [[[[`Ni`, 0.25], [`Co`, 0.25]], origin], [[[`Fe`, 0.5]], origin]], scaling: `2x2x2`, counts: { Fe: 4, Ni: 2, Co: 2 }, n_vacancies: 0 },
    // equivalent sites pool their quotas: 8 half-Fe sites in the unit cell give 4 Fe, not 8
    { name: `equivalent sites pooled at 1x1x1`, sites: [0, 0.25, 0.5, 0.75].flatMap((x) => [[half, [x, 0, 0]], [half, [x, 0.5, 0]]]), scaling: `1x1x1`, counts: { Fe: 4, Ni: 4 }, n_vacancies: 0 },
  ] as { name: string; sites: [SpeciesInput[], Vec3][]; scaling: string; counts: Record<string, number>; n_vacancies: number }[])(
    `$name: exact quotas`,
    ({ sites, scaling, counts, n_vacancies }) => {
      for (const seed of [0, 1, 2]) {
        const { structure, report } = order_disordered_structure(crystal(sites), scaling, seed)
        expect(species_counts(structure)).toStrictEqual(counts)
        expect(report.n_vacancies).toBe(n_vacancies)
        expect(has_disordered_sites(structure)).toBe(false)
        // no two sites stacked at one position
        const positions = structure.sites.map(({ xyz }) => xyz.map((val) => val.toFixed(6)).join(` `))
        expect(new Set(positions).size).toBe(positions.length)
      }
    },
  )

  test(`H and D stay two species`, () => {
    const disordered = crystal([
      [
        [
          [`H`, 0.25],
          [`H`, 0.75],
        ],
        origin,
      ],
    ])
    disordered.sites[0].species[1].isotope = `D`
    const { structure } = order_disordered_structure(disordered, `2x2x1`, 0)
    const isotopes = structure.sites.map(({ species }) => species[0].isotope ?? `H`)
    expect(isotopes.toSorted()).toStrictEqual([`D`, `D`, `D`, `H`])
  })

  // 5 equal species on 4 fcc sites x 8 images: 6.4 each, so 2 of the 5 get a 7th atom. Ties
  // must go to random species: a fixed order skewed every seed to the same first-listed ones.
  test(`rounding ties are drawn per seed, never always the first species`, () => {
    const metals = [`Co`, `Cr`, `Fe`, `Mn`, `Ni`] as const
    const hea: SpeciesInput[] = metals.map((el) => [el, 0.2])
    const fcc: Vec3[] = [origin, [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]]
    const input = crystal(fcc.map((abc) => [hea, abc]))
    const winners = new Set<string>()
    for (const seed of [0, 1, 2, 3, 4, 5]) {
      const counts = species_counts(order_disordered_structure(input, `2x2x2`, seed).structure)
      expect(sorted_numbers(Object.values(counts))).toStrictEqual([6, 6, 6, 7, 7])
      winners.add(metals.filter((element) => counts[element] === 7).join(` `))
    }
    expect(winners.size).toBeGreaterThan(1)
  })

  const bonded_crystal = (partials: SpeciesInput[], order: 1 | 2) => {
    const input = crystal([
      ...partials.map((spec): [SpeciesInput[], Vec3] => [[spec], origin]),
      [[[`O`, 1]], center],
    ])
    const bond = { site_idx_1: partials.length - 1, site_idx_2: partials.length, order }
    input.properties = { bonds: [bond] }
    return { input, bond }
  }
  // oxfmt-ignore
  const bonded_cases: [string, SpeciesInput[], Vec3, 1 | 2, number][] = [
    [`split elements`, half, [2, 2, 2], 2, 3],
    [`split records for one element`, [[`Fe`, 0.25], [`Fe`, 0.75]], [2, 2, 2], 2, 3],
    [`a zero-occupancy first record`, [[`Fe`, 0], [`Fe`, 0.5]], [2, 2, 2], 2, 3],
    [`a half-vacant site`, [[`Li`, 0.5]], [2, 1, 1], 1, 0],
  ]
  test.each(bonded_cases)(
    `%s: only the selected source's label and bonds survive`,
    (_name, partials, scaling, order, seed) => {
      const { input, bond } = bonded_crystal(partials, order)
      const { structure, report } = order_disordered_structure(input, scaling, seed)
      const n_images = scaling[0] * scaling[1] * scaling[2]
      const labels = structure.sites.map(({ label }) => label.split(`_`)[0])
      const expected_labels = input.sites.flatMap(({ label, species }) =>
        Array<string>(n_images * species[0].occu).fill(label),
      )
      expect(labels.toSorted()).toStrictEqual(expected_labels.toSorted())
      expect(structure.sites.map(({ species }) => species[0].element)).toStrictEqual(
        labels.map((label) => label.replace(/\d+$/, ``)),
      )
      const bonds = structure.properties?.bonds ?? []
      const start = input.sites[bond.site_idx_1].label
      const end = input.sites[bond.site_idx_2].label
      expect(bonds).toHaveLength(expected_labels.filter((label) => label === start).length)
      for (const { site_idx_1, site_idx_2, order: actual_order } of bonds)
        expect([labels[site_idx_1], labels[site_idx_2], actual_order]).toStrictEqual([
          start,
          end,
          order,
        ])
      const [group] = report.sites
      expect(report.sites).toHaveLength(1)
      expect(group.source_site_indices).toStrictEqual([...partials.keys()])
      expect(group.species).toHaveLength(new Set(partials.map(([el]) => el)).size)
    },
  )

  test.each([`2x2x1`, `1 1 0, -1 1 0, 0 0 1`])(
    `periodic split records keep their seeded positions, properties and bonds in a %s supercell`,
    (scaling) => {
      const { input, bond } = bonded_crystal(half, 2)
      input.lattice.pbc = [true, true, false]
      input.sites[1].properties = { magmom: 2 }
      const shifted = structuredClone(input)
      shifted.sites[1].abc = [1, -2, 0]
      shifted.sites[1].xyz = [4, -8, 0]
      shifted.properties = { bonds: [{ ...bond, cell_shift: [1, -2, 0] }] }
      for (const seed of [0, 7]) {
        const order = (value: Crystal) => order_disordered_structure(value, scaling, seed)
        const expected = order(input)
        expect(expected.report.n_vacancies).toBe(0)
        expect(order(shifted)).toStrictEqual(expected)
      }
      // A sub-tolerance separation across the periodic face still denotes one position.
      shifted.sites[1].abc[0] -= 1e-9
      shifted.sites[1].xyz[0] -= 4e-9
      expect(order_disordered_structure(shifted, scaling, 7).report.n_vacancies).toBe(0)
      shifted.sites[1].abc[2] = 1
      shifted.sites[1].xyz[2] = 4
      expect(order_disordered_structure(shifted, scaling, 7).report.sites).toHaveLength(2)
    },
  )

  test(`near-full and trace split occupancies draw the same atoms as one mixed site`, () => {
    const mixture: SpeciesInput[] = [
      [`Fe`, 0.9995],
      [`Ni`, 0.0005],
    ]
    const order = (sites: [SpeciesInput[], Vec3][]) =>
      order_disordered_structure(crystal(sites), `20x10x10`, 7)
    const split = order(mixture.map((entry) => [[entry], origin]))
    const mixed = order([[mixture, origin]])
    expect(split.structure.sites).toHaveLength(2000)
    const atoms = ({ sites }: Crystal) => sites.map(({ species, xyz }) => ({ species, xyz }))
    expect(atoms(split.structure)).toStrictEqual(atoms(mixed.structure))
    expect(split.report.sites[0].species).toStrictEqual(mixed.report.sites[0].species)
  })

  test(`report gives requested vs realised fractions`, () => {
    const { report } = order_disordered_structure(single_site(...thirds), `2x2x2`, 0)
    const [site] = report.sites
    expect(report.n_images).toBe(8)
    // species sorted by key; which of the three equal remainders loses is the seed's draw
    expect(site.species.map(({ element }) => element)).toStrictEqual([`Co`, `Fe`, `Ni`])
    const realised = site.species.map((entry) => entry.realised)
    expect(sorted_numbers(realised)).toStrictEqual([2 / 8, 3 / 8, 3 / 8])
    expect(site.vacancy).toStrictEqual({ requested: 0, realised: 0 })
    // the largest gap is Ni's 2/8 vs 1/3; 1e-15 is a few f64 eps on 1/12
    expect(Math.abs(report.max_deviation - 1 / 12)).toBeLessThan(1e-15)
  })

  test(`pooled sites retain each input's exact charge and requested fraction`, () => {
    const records: SpeciesInput[] = [
      [`Fe`, 0.5, 0],
      [`Fe`, 0.5, -0],
      [`Fe`, 0.5 + 1e-14, 0],
    ]
    const input = crystal(records.map((spec, idx) => [[spec], [idx / 4, 0, 0]]))
    const { report } = order_disordered_structure(input, 2, 7)
    const requested = report.sites.map(({ species: [spec] }) => [
      spec.element,
      spec.requested,
      spec.oxidation_state,
    ])
    expect(requested).toStrictEqual(records)
  })

  test(`same seed gives the same structure, other seeds another`, () => {
    const order = (seed: number) => order_disordered_structure(fe_ni, `4x4x4`, seed)
    expect(order(7)).toStrictEqual(order(7))
    const draws = [0, 1, 2].map((seed) =>
      order(seed)
        .structure.sites.map(({ species }) => species[0].element)
        .join(` `),
    )
    expect(new Set(draws).size).toBe(3)
  })

  // Copies of one Ti keep 4 to 6 of their O. Pooled by the cell site they came from, only
  // those with the most O drew a polyhedron.
  test(`every Ti of an ordered O-deficient perovskite gets a polyhedron`, () => {
    const perovskite = make_srtio3(`body`)
    for (const { species } of perovskite.sites)
      if (species[0].element === `O`) species[0].occu = 0.9167
    const { structure, report } = order_disordered_structure(perovskite, `2x2x2`, 1)
    expect(report.n_vacancies).toBe(2)
    const bonds = electroneg_ratio(structure, { pbc: structure.lattice.pbc })
    expect(compute_polyhedra(structure, bonds)).toHaveLength(8)
  })

  test(`ordered structures pass through as their plain supercell`, () => {
    const input = crystal([
      [[[`Na`, 1]], origin],
      [[[`Cl`, 0.999]], center], // full at the inclusive OCCUPANCY_TOL boundary
    ])
    expect(has_disordered_sites(input)).toBe(false)
    const { structure, report } = order_disordered_structure(input, `2x1x1`, 0)
    expect(structure).toStrictEqual(make_supercell(input, `2x1x1`))
    expect(report).toStrictEqual({ n_images: 2, sites: [], n_vacancies: 0, max_deviation: 0 })
    expect(order_disordered_structure(input, `1x1x1`, 0).structure).toBe(input)
  })

  // oxfmt-ignore
  test.each([
    [`non-finite occupancy`, [[[[`Fe`, NaN]], origin]], 0, /invalid occupancy NaN/],
    [`infinite occupancy`, [[[[`Fe`, Infinity], [`Ni`, 0.5]], origin]], 0, /invalid occupancy Infinity/],
    [`negative occupancy`, [[[[`Fe`, -0.2], [`Ni`, 0.5]], origin]], 0, /invalid occupancy -0.2/],
    [`occupancy sum above 1`, [[[[`Fe`, 0.6], [`Ni`, 0.6]], origin]], 0, /sum to 1.2 > 1/],
    [`split sites summing above 1`, [[[[`Fe`, 0.7]], origin], [[[`Ni`, 0.7]], origin]], 0, /sum to 1.4 > 1/],
    [`empty species beside a disordered site`, [[[], origin], [[[`Fe`, 0.5]], center]], 0, /Site 0 has no species/],
    [`non-integer seed`, [[[[`Fe`, 0.5]], origin]], 1.5, /Seed must be an integer/],
  ] as [string, [SpeciesInput[], Vec3][], number, RegExp][])(`throws on %s`, (_name, sites, seed, error) => {
    expect(() => order_disordered_structure(crystal(sites), `2x2x2`, seed)).toThrow(error)
  })
})

test(`Order passes supercell and seed, and shows what the callback throws`, async () => {
  const order_disorder = vi.fn()
  const props = { structure: fe_ni, order_disorder, controls_open: true, scene_props: {} }
  const target = mount_in_test(StructureControls, props)
  await tick()
  const seed = query<HTMLInputElement>(target, `input[aria-label="Ordering seed"]`)
  await type_into(seed, 7)
  const button = query<HTMLButtonElement>(target, `[data-key="order_disorder"] button`)
  button.click()
  expect(order_disorder).toHaveBeenCalledWith(`2x2x2`, 7)
  order_disorder.mockImplementation(() => {
    throw new Error(`Site 0 occupancies sum to 1.2 > 1`)
  })
  button.click()
  await tick()
  expect(target.textContent).toContain(`Site 0 occupancies sum to 1.2 > 1`)
})
