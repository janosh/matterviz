import { filter_entries_at_temperature } from '#lib/convex-hull/helpers.ts'
import type { HullModel } from '#lib/convex-hull/model.ts'
import { compute_energy_mode_info, compute_hull_model } from '#lib/convex-hull/model.ts'
import type { PhaseData } from '#lib/convex-hull/types.ts'
import { describe, expect, expectTypeOf, test } from 'vite-plus/test'
import { make_phase } from '../test-fixtures.ts'

const precomputed = { e_form_per_atom: -1, e_above_hull: 0 }
const full_refs = [
  make_phase({ Fe: 1 }, -4, precomputed),
  make_phase({ O: 1 }, -2, precomputed),
]
const compound = make_phase({ Fe: 1, O: 1 }, -7.5, precomputed)

describe(`compute_energy_mode_info`, () => {
  const complete = [...full_refs, compound]
  const no_hull_dist = [
    ...full_refs,
    make_phase({ Fe: 1, O: 1 }, -7.5, { e_form_per_atom: -1 }),
  ]
  const no_e_form = [...full_refs, make_phase({ Fe: 1, O: 1 }, -7.5)]
  test.each([
    [`user choice`, complete, `precomputed`, false, `precomputed`, true],
    [`corrections void precomputed`, complete, `precomputed`, true, `on-the-fly`, true],
    // build_hull_model fills missing hull distances from the precomputed E_form, so they
    // don't force recomputing E_form (which overwrote E_form-only data with 0 eV energies)
    [`missing hull distances`, no_hull_dist, `precomputed`, false, `precomputed`, true],
    [`missing E_form`, no_e_form, `precomputed`, false, `on-the-fly`, true],
    [`no O reference`, [full_refs[0], compound], `on-the-fly`, true, `precomputed`, false],
  ] as const)(`%s`, (_label, entries, mode, corrections, energy_mode, can_compute) => {
    expect(compute_energy_mode_info([...entries], mode, corrections)).toMatchObject({
      energy_mode,
      can_compute,
    })
  })
})

describe(`compute_hull_model`, () => {
  test.each([2, 3, 4] as const)(
    `builds an immutable-input %i-component model for renderers and stats`,
    (dim) => {
      const elements = [`Li`, `Fe`, `O`, `Na`].slice(0, dim)
      const composition = Object.fromEntries(elements.map((element) => [element, 1]))
      const entries = Object.freeze(
        [
          ...elements.map((element) => make_phase({ [element]: 1 }, 0)),
          make_phase(composition, -2, { entry_id: `excluded`, exclude_from_hull: true }),
          make_phase(composition, -1, {
            entry_id: `stable`,
            e_above_hull: 0.5,
            is_stable: false,
          }),
          make_phase(composition, 0.25, { entry_id: `unstable` }),
        ].map((entry) =>
          Object.freeze({ ...entry, composition: Object.freeze(entry.composition) }),
        ),
      )
      const original = structuredClone(entries)
      const model = compute_hull_model(entries)
      expectTypeOf<HullModel[`entries`][number]>().toEqualTypeOf<
        Readonly<HullModel[`entries`][number]>
      >()
      expectTypeOf(model.entries[0].composition).toEqualTypeOf<
        Readonly<(typeof model.entries)[0][`composition`]>
      >()
      expectTypeOf(model.facets[0].normal).toEqualTypeOf<readonly number[]>()
      expectTypeOf(model.facets[0].vertex_indices).toEqualTypeOf<readonly number[]>()
      expectTypeOf<NonNullable<HullModel[`phase_stats`]>[`hull_distance`]>().toEqualTypeOf<
        Readonly<{ max: number; avg: number }>
      >()
      expect(entries).toStrictEqual(original)
      expect(model.entries.find((entry) => entry.entry_id === `stable`)).toMatchObject({
        e_form_per_atom: -1,
        e_above_hull: 0,
        is_stable: true,
      })
      expect(model.entries.find((entry) => entry.entry_id === `excluded`)?.is_stable).toBe(
        false,
      )
      const unstable_distance = model.entries.find(
        (entry) => entry.entry_id === `unstable`,
      )?.e_above_hull
      if (unstable_distance === undefined) throw new Error(`Missing hull distance`)
      expect(Math.abs(unstable_distance - 1.25)).toBeLessThanOrEqual(4 * Number.EPSILON)
      expect(model.facets.length).toBeGreaterThan(0)
      const facet_entries = model.facets.flatMap((facet) =>
        facet.vertex_indices.map((idx) => model.entries[idx]),
      )
      expect(facet_entries.every((entry) => !entry.exclude_from_hull)).toBe(true)
      const stable_vertices = facet_entries.filter((entry) => entry.entry_id === `stable`)
      expect(stable_vertices.length).toBeGreaterThan(0)
      for (const entry of stable_vertices) {
        expect(entry).toMatchObject({ e_above_hull: 0, is_stable: true })
        expect(entry).toBe(model.entries.find((candidate) => candidate.entry_id === `stable`))
      }
      expect(model.phase_stats).toMatchObject({ total: dim + 3, stable: dim + 1, unstable: 2 })
    },
  )

  // Precomputed E_form builds the hull when E_form can't be recomputed (no Fe/O entries) and
  // when quickhull finds no facets: too few points used to fall back to the plane E_form = 0,
  // putting a lone off-zero unary 0.1 eV above the hull it alone defines
  test(`precomputed E_form without unary references or facets gets hull distances`, () => {
    const entries = [
      make_phase({ Fe: 1, O: 1 }, -5, { e_form_per_atom: -1.5 }),
      make_phase({ Fe: 2, O: 3 }, -5, { e_form_per_atom: -1.7 }),
      // a value carried by the data is kept in precomputed mode
      make_phase({ Fe: 1, O: 2 }, -5, { e_form_per_atom: -0.5, e_above_hull: 0.9 }),
    ]
    const on_hull = { e_above_hull: 0, is_stable: true }
    expect(compute_hull_model(entries).entries.slice(0, 3)).toMatchObject([
      on_hull,
      on_hull,
      { e_above_hull: 0.9 },
    ])
    // Excluded entries keep raw signed distances to the tilted line E = 0.1 x_Fe
    const flat = compute_hull_model([
      make_phase({ Fe: 1 }, -8, { e_form_per_atom: 0.1 }),
      make_phase({ O: 1 }, -5, { e_form_per_atom: 0 }),
      make_phase({ Fe: 1, O: 1 }, -5, { e_form_per_atom: 0.3, exclude_from_hull: true }),
      make_phase({ Fe: 2, O: 1 }, -5, { e_form_per_atom: -0.5, exclude_from_hull: true }),
    ])
    const excluded = (dist: number) => ({
      e_above_hull: expect.closeTo(dist, 12),
      is_stable: false,
    })
    expect(flat).toMatchObject({
      facets: [],
      entries: [on_hull, on_hull, excluded(0.25), excluded(-0.5 - 0.2 / 3)],
    })
  })

  // Temperature filtering drops the 0 K E_form of entries with free energies; with Na only
  // E_form-only, precomputed mode left LiO without one and it vanished from the hull
  test(`precomputed mode computes a dropped E_form where references allow`, () => {
    const entries: PhaseData[] = [
      { composition: { Na: 1 }, e_form_per_atom: 0 },
      make_phase({ Li: 1 }, -2),
      make_phase({ O: 1 }, -5),
      { composition: { Na: 1, O: 1 }, e_form_per_atom: -1, entry_id: `NaO` },
      make_phase({ Li: 1, O: 1 }, -6, {
        e_form_per_atom: -2.5,
        entry_id: `LiO`,
        temperatures: [300, 1000],
        free_energies: [-6, -6.5],
      }),
    ]
    const model = compute_hull_model(filter_entries_at_temperature(entries, 1000))
    const e_form_of = (id: string) =>
      model.entries.find(({ entry_id }) => entry_id === id)?.e_form_per_atom
    // G(1000 K) - (G_Li + G_O) / 2 = -6.5 + 3.5
    expect([e_form_of(`LiO`), e_form_of(`NaO`)]).toStrictEqual([-3, -1])
  })

  // E_form-only data keeps its E_form in either mode: recomputing it from 0 eV energies put
  // every entry at E_form = 0 on a flat stable hull
  test.each([`precomputed`, `on-the-fly`] as const)(
    `E_form-only entries keep their E_form (%s)`,
    (energy_source_mode) => {
      const entries = (
        [
          [{ Li: 1 }, 0],
          [{ O: 1 }, 0],
          [{ Li: 2, O: 1 }, -2],
          [{ Li: 1, O: 1 }, -1],
        ] as const
      ).map(([composition, e_form_per_atom]): PhaseData => ({ composition, e_form_per_atom }))
      const model = compute_hull_model(entries, { energy_source_mode })
      // hull Li (0) → Li2O (−2 at x_O = 1/3) → O (0) is −1.5 at x_O = 1/2, so LiO sits 0.5 above
      expect(model.entries).toMatchObject([
        { e_form_per_atom: 0, e_above_hull: 0, is_stable: true },
        { e_form_per_atom: 0, e_above_hull: 0, is_stable: true },
        { e_form_per_atom: -2, e_above_hull: 0, is_stable: true },
        { e_form_per_atom: -1, e_above_hull: expect.closeTo(0.5, 12), is_stable: false },
      ])
    },
  )

  // Entries with energies but no reference to place them used to vanish without a word
  test.each([
    [`no O entry`, [make_phase({ Fe: 1 }, -8)], `O`],
    [`no unary at all`, [], `Fe, O`],
    [
      `an O entry without energy`,
      [make_phase({ Fe: 1 }, -8), { composition: { O: 1 }, e_form_per_atom: 0 }],
      `O`,
    ],
  ] satisfies [string, PhaseData[], string][])(
    `names the missing elemental reference: %s`,
    (_name, unaries, missing) => {
      const entries = [...unaries, make_phase({ Fe: 1, O: 1 }, -7.5)]
      expect(() => compute_hull_model(entries)).toThrow(
        `No elemental reference energy for ${missing} to place its compounds`,
      )
    },
  )

  // An excluded unary is never a formation-energy reference: from absolute energies nothing
  // with Fe can be placed, while precomputed E_form still plots against a synthetic Fe corner
  test(`an excluded unary is no reference but gets a synthetic corner, left out of counts`, () => {
    const absolute = [
      make_phase({ Fe: 1 }, -8, { exclude_from_hull: true }),
      make_phase({ O: 1 }, -4),
      make_phase({ Fe: 1, O: 1 }, -7.5),
    ]
    const from_energies = compute_hull_model(absolute, { energy_source_mode: `on-the-fly` })
    expect(
      from_energies.entries.filter((entry) => entry.composition.Fe && !entry.is_synthetic),
    ).toStrictEqual([])

    const e_forms = [0.1, 0, -1.5, -0.5]
    const entries = [
      make_phase({ Fe: 1 }, -8, { exclude_from_hull: true }),
      make_phase({ O: 1 }, -4),
      make_phase({ Fe: 1, O: 1 }, -7.5),
      make_phase({ Fe: 3, O: 1 }, -7.5),
    ].map((entry, idx) => ({ ...entry, e_form_per_atom: e_forms[idx] }))
    const model = compute_hull_model(entries, { energy_source_mode: `on-the-fly` })
    expect(model.entries.at(-1)).toMatchObject({ composition: { Fe: 1 }, is_synthetic: true })
    // the hull runs Fe corner (0) → FeO (−1.5): at x_O = 0.25 it is −0.75, so Fe3O at −0.5
    // sits 0.25 eV/atom above it
    expect(model.entries[3].e_above_hull).toBeCloseTo(0.25, 12)
    expect(model.phase_stats?.total).toBe(entries.length)
  })

  test(`supports pseudo-components and rejects an unrenderable arity`, () => {
    const entries = [
      make_phase({ BaO: 1 }, 0),
      make_phase({ TiO2: 1 }, 0),
      make_phase({ BaO: 1, TiO2: 1 }, -1),
    ]
    expect(compute_hull_model(entries, { components: [`BaO`, `TiO2`] }).entries).toHaveLength(
      3,
    )
    // flat lower hull (end members, a phase on the tie line) takes the plane-through-corners path
    for (const flat_entries of [
      entries.slice(0, 2),
      [...entries.slice(0, 2), make_phase({ BaO: 1, TiO2: 1 }, 0)],
    ]) {
      const flat = compute_hull_model(flat_entries, { components: [`BaO`, `TiO2`] })
      expect(flat.facets).toStrictEqual([])
      expect(flat.entries.map((entry) => entry.e_above_hull)).toStrictEqual(
        flat_entries.map(() => 0),
      )
    }
    expect(() => compute_hull_model([])).toThrow(`found 0`)
  })
})
