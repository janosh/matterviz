import type { ElementSymbol } from '#lib/element/index.ts'
import type { Vec3 } from '#lib/math.ts'
import type { Crystal, Species } from '#lib/structure/index.ts'
import {
  has_disordered_sites,
  order_disordered_structure,
} from '#lib/structure/order-disorder.ts'
import { make_supercell } from '#lib/structure/supercell.ts'
import StructureControls from '#lib/structure/StructureControls.svelte'
import { mount, tick } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { set_input } from '../setup.ts'
import { make_crystal } from '../test-fixtures.ts'

type SpeciesInput = [ElementSymbol, number, number?] // element, occu, oxidation state

// Cubic 4 Å crystal whose sites hold the given (possibly partial) species
const crystal = (sites: [SpeciesInput[], Vec3][]): Crystal => {
  const base = make_crystal(
    4,
    sites.map(([species, abc]) => ({ element: species[0]?.[0] ?? `X`, abc })),
  )
  const to_species = ([element, occu, oxidation_state]: SpeciesInput): Species => ({
    element,
    occu,
    ...(oxidation_state !== undefined && { oxidation_state }),
  })
  return {
    ...base,
    sites: base.sites.map((site, idx) => ({
      ...site,
      species: sites[idx][0].map(to_species),
    })),
  }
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

describe(`order_disordered_structure`, () => {
  // oxfmt-ignore
  test.each([
    { name: `50/50 site`, sites: [[[[`Fe`, 0.5], [`Ni`, 0.5]], origin]], scaling: `2x2x2`, counts: { Fe: 4, Ni: 4 }, n_vacancies: 0 },
    { name: `three-element thirds`, sites: [[[[`Fe`, 1 / 3], [`Co`, 1 / 3], [`Ni`, 1 / 3]], origin]], scaling: `3x1x1`, counts: { Fe: 1, Co: 1, Ni: 1 }, n_vacancies: 0 },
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
    { name: `equivalent sites pooled at 1x1x1`, sites: [0, 0.25, 0.5, 0.75].flatMap((x) => [[[[`Fe`, 0.5], [`Ni`, 0.5]], [x, 0, 0]], [[[`Fe`, 0.5], [`Ni`, 0.5]], [x, 0.5, 0]]]), scaling: `1x1x1`, counts: { Fe: 4, Ni: 4 }, n_vacancies: 0 },
  ] as { name: string; sites: [SpeciesInput[], Vec3][]; scaling: string; counts: Record<string, number>; n_vacancies: number }[])(
    `$name: exact quotas`,
    ({ sites, scaling, counts, n_vacancies }) => {
      for (const seed of [0, 1, 2]) {
        const { structure, report } = order_disordered_structure(crystal(sites), scaling, seed)
        expect(species_counts(structure)).toEqual(counts)
        expect(report.n_vacancies).toBe(n_vacancies)
        expect(has_disordered_sites(structure)).toBe(false)
        // no two sites stacked at one position
        const positions = structure.sites.map(({ xyz }) => xyz.map((val) => val.toFixed(6)).join(` `))
        expect(new Set(positions).size).toBe(positions.length)
      }
    },
  )

  // 5 equal species on 4 fcc sites x 8 images: 6.4 each, so 2 of the 5 get a 7th atom. Ties
  // must go to random species: a fixed order skewed every seed to the same first-listed ones.
  test(`rounding ties are drawn per seed, never always the first species`, () => {
    const hea: SpeciesInput[] = [`Co`, `Cr`, `Fe`, `Mn`, `Ni`].map((el) => [
      el as ElementSymbol,
      0.2,
    ])
    const fcc: Vec3[] = [origin, [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]]
    const input = crystal(fcc.map((abc) => [hea, abc]))
    const winners = new Set<string>()
    for (const seed of [0, 1, 2, 3, 4, 5]) {
      const counts = species_counts(order_disordered_structure(input, `2x2x2`, seed).structure)
      expect(Object.values(counts).toSorted((val_a, val_b) => val_a - val_b)).toEqual([
        6, 6, 6, 7, 7,
      ])
      winners.add(
        Object.keys(counts)
          .filter((key) => counts[key] === 7)
          .toSorted()
          .join(` `),
      )
    }
    expect(winners.size).toBeGreaterThan(1)
  })

  test.each([
    { second: `Ni`, occu: [0.5, 0.5], counts: [4, 4] },
    { second: `Fe`, occu: [0.25, 0.75], counts: [2, 6] },
    { second: `Fe`, occu: [0, 0.5], counts: [0, 4] },
  ] as const)(
    `split Fe/$second at $occu keep their own labels and bonds and report as one site`,
    ({ second, occu, counts }) => {
      const input = crystal([
        [[[`Fe`, occu[0]]], origin],
        [[[second, occu[1]]], origin],
        [[[`O`, 1]], center],
      ])
      input.properties = { bonds: [{ site_idx_1: 1, site_idx_2: 2, order: 2 }] }
      const { structure, report } = order_disordered_structure(input, `2x2x2`, 3)
      expect(structure.sites).toHaveLength(8 + counts[0] + counts[1])
      for (const [idx, element] of [`Fe`, second].entries()) {
        const source_copies = structure.sites.filter(({ label }) =>
          label.startsWith(`${element}${idx}_`),
        )
        expect(source_copies.map(({ species }) => species[0].element)).toEqual(
          Array(counts[idx]).fill(element),
        )
      }
      const bonds = structure.properties?.bonds ?? []
      expect(bonds).toHaveLength(counts[1])
      for (const { site_idx_1, site_idx_2, order } of bonds) {
        expect([
          structure.sites[site_idx_1].label.split(`_`)[0],
          structure.sites[site_idx_2].species[0].element,
          order,
        ]).toEqual([`${second}1`, `O`, 2])
      }
      expect(report.sites.map(({ source_site_indices }) => source_site_indices)).toEqual([
        [0, 1],
      ])
      expect(report.sites[0].species).toHaveLength(second === `Fe` ? 1 : 2)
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
    expect(atoms(split.structure)).toEqual(atoms(mixed.structure))
    expect(split.report.sites[0].species).toEqual(mixed.report.sites[0].species)
  })

  test(`report gives requested vs realised fractions`, () => {
    const input = crystal([
      [
        [
          [`Fe`, 1 / 3],
          [`Co`, 1 / 3],
          [`Ni`, 1 / 3],
        ],
        origin,
      ],
    ])
    const { report } = order_disordered_structure(input, `2x2x2`, 0)
    const [site] = report.sites
    expect(report.n_images).toBe(8)
    // species sorted by key; which of the three equal remainders loses is the seed's draw
    expect(site.species.map(({ element }) => element)).toEqual([`Co`, `Fe`, `Ni`])
    expect(
      site.species.map(({ realised }) => realised).toSorted((val_a, val_b) => val_a - val_b),
    ).toEqual([2 / 8, 3 / 8, 3 / 8])
    expect(site.vacancy).toEqual({ requested: 0, realised: 0 })
    // the largest gap is Ni's 2/8 vs 1/3; 1e-15 is a few f64 eps on 1/12
    expect(Math.abs(report.max_deviation - 1 / 12)).toBeLessThan(1e-15)
  })

  test(`same seed gives the same structure, other seeds another`, () => {
    const input = crystal([
      [
        [
          [`Fe`, 0.5],
          [`Ni`, 0.5],
        ],
        origin,
      ],
    ])
    const elements = (seed: number) =>
      order_disordered_structure(input, `4x4x4`, seed)
        .structure.sites.map(({ species }) => species[0].element)
        .join(` `)
    expect(order_disordered_structure(input, `4x4x4`, 7)).toEqual(
      order_disordered_structure(input, `4x4x4`, 7),
    )
    // C(64, 32) orderings, so two seeds agreeing by chance is ~1e-18
    expect(new Set([0, 1, 2].map(elements)).size).toBe(3)
  })

  test(`ordered structures pass through as their plain supercell`, () => {
    const input = crystal([
      [[[`Na`, 1]], origin],
      [[[`Cl`, 0.9999]], center], // full within OCCUPANCY_TOL
    ])
    expect(has_disordered_sites(input)).toBe(false)
    const { structure, report } = order_disordered_structure(input, `2x1x1`, 0)
    expect(structure).toEqual(make_supercell(input, `2x1x1`))
    expect(report).toEqual({ n_images: 2, sites: [], n_vacancies: 0, max_deviation: 0 })
    expect(order_disordered_structure(input, `1x1x1`, 0).structure).toBe(input)
  })

  test(`bonds to vacant images are dropped and the rest reindexed`, () => {
    const input = crystal([
      [[[`Li`, 0.5]], origin],
      [[[`O`, 1]], center],
    ])
    input.properties = { bonds: [{ site_idx_1: 0, site_idx_2: 1, order: 1 }] }
    const { structure } = order_disordered_structure(input, `2x1x1`, 0)
    expect(structure.sites.map(({ species }) => species[0].element).toSorted()).toEqual([
      `Li`,
      `O`,
      `O`,
    ])
    const bonds = structure.properties?.bonds ?? []
    expect(bonds).toHaveLength(1)
    const [{ site_idx_1, site_idx_2 }] = bonds
    expect(structure.sites[site_idx_1].species[0].element).toBe(`Li`)
    expect(structure.sites[site_idx_2].species[0].element).toBe(`O`)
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

describe(`StructureControls order-disorder row`, () => {
  const disordered = crystal([
    [
      [
        [`Fe`, 0.5],
        [`Ni`, 0.5],
      ],
      origin,
    ],
  ])
  const mount_row = async (structure: Crystal, order_disorder = vi.fn()) => {
    const target = document.createElement(`div`)
    document.body.append(target)
    const props = { structure, controls_open: true, scene_props: {}, order_disorder }
    mount(StructureControls, { target, props })
    await tick()
    const seed = target.querySelector<HTMLInputElement>(`input[aria-label="Ordering seed"]`)
    return { target, seed, order_disorder }
  }

  test.each([
    [`disordered`, disordered, true],
    [`ordered`, crystal([[[[`Fe`, 1]], origin]]), false],
  ])(`%s structure shows the row: %s`, async (_name, structure, shown) => {
    expect((await mount_row(structure)).seed !== null).toBe(shown)
  })

  test(`Order passes supercell and seed, and shows what the callback throws`, async () => {
    const order_disorder = vi.fn()
    const { target, seed } = await mount_row(disordered, order_disorder)
    if (!seed) throw new Error(`seed input missing`)
    set_input(seed, 7)
    await tick()
    const button = [...target.querySelectorAll(`button`)].find(
      (btn) => btn.textContent?.trim() === `Order`,
    )
    button?.click()
    expect(order_disorder).toHaveBeenCalledWith(`2x2x2`, 7)
    order_disorder.mockImplementation(() => {
      throw new Error(`Site 0 occupancies sum to 1.2 > 1`)
    })
    button?.click()
    await tick()
    expect(target.textContent).toContain(`Site 0 occupancies sum to 1.2 > 1`)
  })
})
