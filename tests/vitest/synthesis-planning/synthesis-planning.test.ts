import type { PhaseData } from '#lib/convex-hull/index.ts'
import {
  analyze_selectivity,
  assign_e_above_hull,
  balance_reaction,
  build_recipe,
  build_route_recipe,
  format_recipe_text,
  DEFAULT_SCORE_WEIGHTS,
  format_plan_text,
  hull_at,
  lookup_precursor_info,
  make_reaction,
  describe_downhill_windows,
  downhill_windows,
  plan_synthesis,
  PRECURSOR_LIBRARY,
  precursor_key,
  prepare_phase_set,
  reaction_energy_at_temperature,
  resolve_phase,
  score_route,
  SYNTHESIS_PLAN_REQUEST_SCHEMA,
  SYNTHESIS_PLANNER_TOOL,
  type CompetingPhase,
  type PlannerPhase,
  type ReactionSpecies,
  type Recipe,
  type SynthesisPlanProgress,
  type SynthesisPlanRequest,
  type SynthesisReaction,
} from '#lib/synthesis-planning/index.ts'
import {
  create_thermo_cache,
  reaction_slice_lines,
  reaction_slice_points,
  slice_point_on_hull,
  solid_reactants,
} from '#lib/synthesis-planning/thermo.ts'
import { format_mev } from '#lib/synthesis-planning/format-mev.ts'
import { format_model_conditions } from '#lib/synthesis-planning/recipe.ts'
import {
  assess_practicality,
  describe_atmosphere,
  describe_interface,
} from '#lib/synthesis-planning/scoring.ts'
import { get_default_gas_provider } from '#lib/convex-hull/gas-thermodynamics.ts'
import { parse_composition } from '#lib/composition/parse.ts'
import * as math from '#lib/math.ts'
import { describe, expect, test, vi } from 'vite-plus/test'
import { make_phase, read_maybe_gz } from '../test-fixtures.ts'

const load_system = (path: string): PhaseData[] => JSON.parse(read_maybe_gz(path))
const ba_ti_c_o = load_system(`src/site/synthesis-planning/Ba-Ti-C-O.json.gz`)
const li_co_c_o = load_system(`src/site/synthesis-planning/Li-Co-C-O.json.gz`)
const ca_c_o = load_system(`src/site/phase-diagrams/ternary/Ca-C-O.json.gz`)
const ba_ti_o = load_system(`src/site/phase-diagrams/ternary/Ba-Ti-O.json.gz`)

// Toy A-B-O system: stable AO, BO2, ABO3 (target), metastable A2BO4 polymorphs, elemental refs
const toy_entries: PhaseData[] = [
  make_phase({ Li: 1 }, 0, { entry_id: `Li` }),
  make_phase({ Ti: 1 }, 0, { entry_id: `Ti` }),
  make_phase({ O: 1 }, 0, { entry_id: `O` }),
  make_phase({ Li: 2, O: 1 }, -2, { entry_id: `Li2O` }),
  make_phase({ Ti: 1, O: 2 }, -3, { entry_id: `TiO2` }),
  make_phase({ Li: 2, Ti: 1, O: 3 }, -2.8, { entry_id: `Li2TiO3` }),
  make_phase({ Li: 4, Ti: 1, O: 4 }, -2.3, { entry_id: `Li4TiO4-a` }),
  make_phase({ Li: 8, Ti: 2, O: 8 }, -2.35, { entry_id: `Li4TiO4-b` }),
]

const find = (phases: PlannerPhase[], formula: string): PlannerPhase => {
  const phase = phases.find((candidate) => candidate.formula === formula)
  if (!phase) throw new Error(`${formula} missing from phase set`)
  return phase
}

// balance_reaction (every precursor used) that throws instead of returning a failure reason
const balance = (
  precursors: PlannerPhase[],
  target: PlannerPhase,
  gases: PlannerPhase[] = [],
) => {
  const balanced = balance_reaction(precursors, target, gases, true)
  if (typeof balanced === `string`) throw new TypeError(balanced)
  return balanced
}

// Reactants and products of a recipe weigh the same; returns its total mass per role
const expect_mass_balance = ({ items }: Recipe) => {
  const mass = (...roles: string[]): number =>
    items
      .filter(({ role }) => roles.includes(role))
      .reduce((sum, { mass_g }) => sum + mass_g, 0)
  expect(mass(`precursor`, `atmosphere`)).toBeCloseTo(mass(`target`, `byproduct`), 9)
  return mass
}

describe(`prepare_phase_set`, () => {
  test(`collapses polymorphs to the lowest-energy entry and keeps all ids resolvable`, () => {
    const phase_set = prepare_phase_set(toy_entries)
    const li4tio4 = find(phase_set.phases, `Li4TiO4`)
    expect(li4tio4.id).toBe(`Li4TiO4-b`)
    expect(li4tio4.energy_per_atom).toBeCloseTo(-2.35, 12)
    expect(resolve_phase(phase_set, `Li4TiO4-a`)?.energy_per_atom).toBeCloseTo(-2.3, 12)
    expect(resolve_phase(phase_set, `Li2 Ti O3`)?.id).toBe(`Li2TiO3`)
    expect(resolve_phase(phase_set, `not a formula`)).toBeNull()
    expect(phase_set.elements).toStrictEqual([`Li`, `O`, `Ti`])
  })

  test(`adds missing elemental references at 0 eV/atom and gas species at μ(T, p)`, () => {
    const without_refs = toy_entries.filter(
      (entry) => Object.keys(entry.composition).length > 1,
    )
    const phase_set = prepare_phase_set(without_refs, {
      temperature: 1000,
      open_species: [`O2`, `CO2`],
      partial_pressures: { CO2: 1 },
    })
    expect(phase_set.elements).toStrictEqual([`C`, `Li`, `O`, `Ti`])
    expect(find(phase_set.phases, `Li`).energy_per_atom).toBe(0)
    expect(find(phase_set.phases, `C`).id).toBe(`ref:C`)
    const oxygen = find(phase_set.phases, `O2`)
    expect(oxygen.is_gas).toBe(true)
    expect(oxygen.n_atoms_per_fu).toBe(2)
    // The O2 gas replaces the elemental O reference and sits below it by T·S
    expect(phase_set.phases.some((phase) => phase.formula === `O`)).toBe(false)
    expect(oxygen.energy_per_atom).toBeLessThan(-1)
    const co2 = find(phase_set.phases, `CO2`)
    expect(co2.molar_mass).toBeCloseTo(44.01, 1)
    expect(co2.energy_per_atom).toBeLessThan(-1.6)
  })

  test(`uses conventional formula units and names for library precursors, resolvable by either formula`, () => {
    const phase_set = prepare_phase_set(
      [
        make_phase({ Li: 1 }, 0),
        make_phase({ O: 1 }, 0),
        make_phase({ H: 1 }, 0),
        make_phase({ Li: 4, O: 4 }, -1.5, { entry_id: `peroxide` }),
        make_phase({ Li: 1, O: 1, H: 1 }, -1.8, { entry_id: `lioh` }),
      ],
      { open_species: [`O2`] },
    )
    const li2o2 = find(phase_set.phases, `Li2O2`)
    expect(li2o2.common_name).toBe(`lithium peroxide`)
    expect(li2o2.n_atoms_per_fu).toBe(4)
    // conventional (Li2O2, LiOH) or reduced (LiO, HLiO) formulas; gases are never resolved
    const queries = [`Li2O2`, `LiO`, `LiOH`, `HLiO`, `O2`]
    expect(queries.map((query) => resolve_phase(phase_set, query)?.id ?? null)).toStrictEqual([
      `peroxide`,
      `peroxide`,
      `lioh`,
      `lioh`,
      null,
    ])
  })

  test(`skips entries without a computable formation energy and warns`, () => {
    const phase_set = prepare_phase_set([
      make_phase({ Li: 1 }, 0),
      make_phase({ Li: 1, O: 1 }, -1),
    ])
    expect(phase_set.warnings).toHaveLength(1)
    expect(phase_set.warnings[0]).toMatch(/Skipped 1 entries/)
    // The skipped LiO entry still contributes O to the element list, so an O reference is added
    expect(phase_set.phases.map((phase) => phase.formula).toSorted()).toStrictEqual([
      `Li`,
      `O`,
    ])
  })
})

describe(`hull_at and assign_e_above_hull`, () => {
  test(`returns the decomposition and hull energy at a composition`, () => {
    const { phases } = prepare_phase_set(toy_entries)
    assign_e_above_hull(phases)
    const li4tio4 = find(phases, `Li4TiO4`)
    // Li4TiO4 (-2.35) vs Li2O + Li2TiO3 mixture: (3·-2 + 6·-2.8)/9 = -2.5333
    expect(li4tio4.e_above_hull).toBeCloseTo(2.5333333 - 2.35, 6)
    const hull = hull_at(
      li4tio4.fractions,
      phases.filter((phase) => phase.id !== li4tio4.id),
    )
    expect(hull?.energy).toBeCloseTo(-2.5333333, 6)
    expect(hull?.decomposition.map(({ phase }) => phase.formula).toSorted()).toStrictEqual([
      `Li2O`,
      `Li2TiO3`,
    ])
    expect(find(phases, `Li2TiO3`).e_above_hull).toBe(0)
    expect(hull_at([0.5, 0.5, 0], [find(phases, `Li`)])).toBeNull()
  })

  // one quickhull up to five elements, an LP per phase past them; gases at firing conditions
  test.each([
    [ba_ti_c_o, false],
    [li_co_c_o, false],
    [[...ba_ti_c_o, ...li_co_c_o], true],
  ])(`matches the per-phase hull_at LP %#`, (entries, uses_lp) => {
    const { phases } = prepare_phase_set(entries, {
      open_species: [`O2`, `CO2`],
      temperature: 1000,
    })
    const solver = vi.spyOn(math, `solve_linear_program`)
    assign_e_above_hull(phases)
    expect(solver.mock.calls.length > 0).toBe(uses_lp)
    solver.mockRestore()
    const errs = phases.map((phase) => {
      const hull_energy = hull_at(phase.fractions, phases)?.energy ?? NaN
      return Math.abs(phase.e_above_hull - Math.max(0, phase.energy_per_atom - hull_energy))
    })
    // measured max |diff| ~1e-15 eV/atom: both solve the same hull
    expect(Math.max(...errs)).toBeLessThan(1e-9)
    expect(phases.filter((phase) => phase.e_above_hull > 0.05).length).toBeGreaterThan(10)
  })
})

describe(`balance_reaction`, () => {
  const conditions = { temperature: 1000, open_species: [`O2`, `CO2`] as const }
  const phase_set = prepare_phase_set(ba_ti_c_o, {
    ...conditions,
    open_species: [...conditions.open_species],
  })
  const gases = phase_set.phases.filter((phase) => phase.is_gas)
  const target = find(phase_set.phases, `BaTiO3`)

  // carbonate + oxide releases CO2; oxygen-poor precursors consume O2 from the atmosphere
  // (2 BaO atoms + 1 Ti + 2 O from O2), both scaled to integer coefficients
  test.each([
    [[`BaCO3`, `TiO2`], `CO2`, 1, 8, `BaCO3 + TiO2 → BaTiO3 + CO2`],
    [[`BaO`, `Ti`], `O2`, -1, 5, `BaO + Ti + O2 → BaTiO3`],
  ])(`balances %j with %s exchange %d`, (formulas, gas, exchange, n_atoms, equation) => {
    const precursors = formulas.map((formula) => find(phase_set.phases, formula))
    const balanced = balance(precursors, target, gases)
    expect(balanced.coefficients).toStrictEqual([1, 1])
    const gas_idx = gases.findIndex(({ formula }) => formula === gas)
    expect(balanced.gas_exchange[gas_idx]).toBeCloseTo(exchange, 9)
    expect(balanced.reactant_atoms).toBe(n_atoms)
    const reaction = make_reaction(precursors, target, gases, balanced)
    expect(reaction.equation).toBe(equation)
    const gas_reactant = reaction.reactants.find(({ phase }) => phase.is_gas)
    expect(gas_reactant?.coefficient ?? 0).toBeCloseTo(Math.max(0, -exchange), 9)
    expect(reaction.driving_force).toBeCloseTo(reaction.energy_per_fu / n_atoms, 12)
    expect(reaction.energy_per_atom).toBeCloseTo(reaction.energy_per_fu / 5, 12)
  })

  test.each([
    [[`BaO`, `TiO2`, `BaCO3`], true, `redundant_precursor`],
    [[`BaO`, `BaCO3`], true, `unbalanced`],
    [[`BaCO3`, `TiO2`], false, `unbalanced`], // closed system: no CO2 sink
  ])(`rejects %j (open=%s) as %s`, (formulas, open, reason) => {
    const precursors = formulas.map((formula) => find(phase_set.phases, formula))
    expect(balance_reaction(precursors, target, open ? gases : [], true)).toBe(reason)
  })
})

describe(`analyze_selectivity`, () => {
  test(`finds competitors on the slice, their driving forces and the inverse hull energy`, () => {
    const entries = [
      ...toy_entries,
      make_phase({ Li: 2, Ti: 2, O: 5 }, -3.1, { entry_id: `Li2Ti2O5` }),
    ]
    const { phases } = prepare_phase_set(entries)
    assign_e_above_hull(phases)
    const precursors = [find(phases, `Li2O`), find(phases, `TiO2`)]
    const target = find(phases, `Li2TiO3`)
    const balanced = balance(precursors, target)
    // Li2O (3 atoms, -2) + TiO2 (3 atoms, -3) → Li2TiO3 (6 atoms, -2.8): ΔE = -16.8 + 15 = -1.8 eV
    expect(balanced.energy_per_fu).toBeCloseTo(-1.8, 9)
    const target_force = balanced.energy_per_fu / balanced.reactant_atoms
    const selectivity = analyze_selectivity(precursors, target, [], phases, target_force)
    const cache = create_thermo_cache()
    const solver = vi.spyOn(math, `solve_linear_program`)
    for (const product of [target, find(phases, `Li2Ti2O5`)]) {
      for (const pair of [precursors, precursors.toReversed()]) {
        const expected = analyze_selectivity(pair, product, [], phases, target_force)
        solver.mockClear()
        const cold = analyze_selectivity(pair, product, [], phases, target_force, cache)
        expect(cold).toStrictEqual(expected)
        const cold_calls = solver.mock.calls.length
        solver.mockClear()
        const warm = analyze_selectivity(pair, product, [], phases, target_force, cache)
        expect(warm).toStrictEqual(expected)
        expect(warm.interfaces[0]).not.toBe(cold.interfaces[0])
        expect(solver.mock.calls.length).toBeLessThan(cold_calls)
      }
    }
    solver.mockRestore()
    // 2 Li2O + TiO2 → Li4TiO4 (9 atoms): -21.15 + 21 = -0.15 eV, a weak competitor
    expect(selectivity.competitors.map((comp) => comp.phase.formula)).toStrictEqual([
      `Li2Ti2O5`,
      `Li4TiO4`,
    ])
    expect(selectivity.competitors[1].driving_force).toBeCloseTo(-0.15 / 9, 9)
    expect(selectivity.competitors[1].more_favorable_than_target).toBe(false)
    // Li2O + 2 TiO2 → Li2Ti2O5: 9·-3.1 - (-6 - 18) = -3.9 eV over 9 reactant atoms
    expect(selectivity.competitors[0].driving_force).toBeCloseTo(-3.9 / 9, 9)
    expect(selectivity.competitors[0].more_favorable_than_target).toBe(true)
    expect(selectivity.target_is_most_favorable).toBe(false)
    expect(selectivity.selectivity_margin).toBeCloseTo(-0.3 + 3.9 / 9, 9)
    // Inverse hull: lowest mixture of {Li2O, TiO2, Li2Ti2O5} at the Li2TiO3 composition is
    // Li2O + Li2Ti2O5 = 2 Li2TiO3 at (-6 - 27.9) / 12 = -2.825 eV/atom, i.e. below the target
    expect(selectivity.inverse_hull_energy).toBeCloseTo(-2.825 + 2.8, 9)
    expect(selectivity.interfaces).toHaveLength(1)
    expect(selectivity.interfaces[0].first_product?.phase.formula).toBe(`Li2Ti2O5`)
    expect(selectivity.interfaces[0].forms_target).toBe(false)
  })

  // Every product P of BaO + TiO2 forms from x BaO + (1 - x) TiO2 atoms, x = x_Ba(P) / x_Ba(BaO),
  // so its driving force per reactant atom is E_P - x E_BaO - (1 - x) E_TiO2 (the kinks of
  // pymatgen's InterfacialReactivity). ~3 eV/atom energies keep round-off near 1e-15
  test(`driving forces along BaO-TiO2 obey mass and energy balance`, () => {
    const { phases, elements } = prepare_phase_set(ba_ti_o)
    assign_e_above_hull(phases)
    const [bao, tio2] = [find(phases, `BaO`), find(phases, `TiO2`)]
    const target = find(phases, `BaTiO3`)
    const balanced = balance([bao, tio2], target)
    const target_force = balanced.energy_per_fu / balanced.reactant_atoms
    const selectivity = analyze_selectivity([bao, tio2], target, [], phases, target_force)
    const products = [
      ...selectivity.competitors,
      { phase: target, driving_force: target_force, mixture: { BaO: 0.4, TiO2: 0.6 } },
    ]
    const formulas = products.map(({ phase }) => phase.formula)
    expect(formulas).toStrictEqual(
      expect.arrayContaining([`Ba4Ti13O30`, `BaTi2O5`, `BaTiO3`, `Ba2TiO4`]),
    )
    const ba_idx = elements.indexOf(`Ba`)
    for (const {
      phase: { formula },
      driving_force,
      mixture,
    } of products) {
      const { fractions, energy_per_atom } = find(phases, formula)
      const x_bao = fractions[ba_idx] / bao.fractions[ba_idx]
      expect(Math.abs((mixture.BaO ?? 0) - x_bao), formula).toBeLessThan(1e-12)
      expect(Math.abs((mixture.TiO2 ?? 0) - (1 - x_bao)), formula).toBeLessThan(1e-12)
      for (const [el_idx, fraction] of fractions.entries()) {
        const mixed = x_bao * bao.fractions[el_idx] + (1 - x_bao) * tio2.fractions[el_idx]
        expect(Math.abs(mixed - fraction), `${formula} ${elements[el_idx]}`).toBeLessThan(
          1e-12,
        )
      }
      const reaction_energy =
        energy_per_atom - x_bao * bao.energy_per_atom - (1 - x_bao) * tio2.energy_per_atom
      expect(Math.abs(driving_force - reaction_energy), formula).toBeLessThan(1e-12)
    }
    expect(selectivity.competitors[0].phase.formula).toBe(`Ba2TiO4`)
  })

  test(`equals the negative reaction energy when nothing competes`, () => {
    const { phases } = prepare_phase_set(
      toy_entries.filter((entry) => !entry.entry_id?.startsWith(`Li4TiO4`)),
    )
    assign_e_above_hull(phases)
    const precursors = [find(phases, `Li2O`), find(phases, `TiO2`)]
    const target = find(phases, `Li2TiO3`)
    const selectivity = analyze_selectivity(precursors, target, [], phases, -0.3)
    expect(selectivity.competitors).toStrictEqual([])
    expect(selectivity.inverse_hull_energy).toBeCloseTo(1.8 / 6, 9)
    expect(selectivity.target_is_most_favorable).toBe(true)
    expect(selectivity.selectivity_margin).toBeCloseTo(-0.3, 12)
  })

  // Chen et al. (Nat. Synth. 2024) define the inverse hull energy against the neighboring stable
  // phases in composition space, not only those the precursors can form: LiTiO2 needs a
  // reduction Li2O + TiO2 can't do alone, yet LiTiO2 + Li2O/2 + O/2 (-15.8 eV) undercuts
  // Li2O + TiO2 (-15 eV) at Li2TiO3 (-16.8 eV), so the depth is 1/6, not 0.3 eV/atom
  test(`inverse hull spans every other phase, not only precursor-reachable ones`, () => {
    const { phases } = prepare_phase_set([
      ...toy_entries,
      make_phase({ Li: 1, Ti: 1, O: 2 }, -3.2, { entry_id: `LiTiO2` }),
    ])
    assign_e_above_hull(phases)
    const target = find(phases, `Li2TiO3`)
    const precursors = [find(phases, `Li2O`), find(phases, `TiO2`)]
    const { inverse_hull_energy } = analyze_selectivity(precursors, target, [], phases, -0.3)
    const others = phases.filter((phase) => phase.id !== target.id)
    const hull = hull_at(target.fractions, others)
    expect(hull?.energy).toBeCloseTo(-15.8 / 6, 12)
    expect(inverse_hull_energy).toBeCloseTo((hull?.energy ?? NaN) - target.energy_per_atom, 12)
    expect(inverse_hull_energy).toBeCloseTo(1 / 6, 12)
  })

  // Li2Ti (-0.6) sits 1/15 eV/atom above Li + LiTi, so the competitor cut drops it, yet without
  // the target it is on the hull: Li2Ti + Ti reach -0.45 at LiTi (-1), a depth of 0.55, not 1
  test(`plan_synthesis takes the inverse hull over phases the competitor cut drops`, () => {
    const plan = plan_synthesis({
      entries: [
        make_phase({ Li: 1 }, 0, { entry_id: `Li` }),
        make_phase({ Ti: 1 }, 0, { entry_id: `Ti` }),
        make_phase({ Li: 1, Ti: 1 }, -1, { entry_id: `LiTi` }),
        make_phase({ Li: 2, Ti: 1 }, -0.6, { entry_id: `Li2Ti` }),
      ],
      target: `LiTi`,
      precursors: { only_common: false, allow: [`Li`, `Ti`] },
    })
    const route = plan.routes.find(({ reaction }) => reaction.equation === `Li + Ti → LiTi`)
    expect(route?.selectivity.inverse_hull_energy).toBeCloseTo(0.55, 12)
  })

  // with no competitors selectivity_margin collapses to the target driving force, so saturating
  // it would echo the driving_force term; an empty list is perfect selectivity and scores 1
  test(`score_route: no competitors is perfect selectivity, not a driving-force echo`, () => {
    const reaction = {
      reactants: [{ phase: { formula: `AO`, is_gas: false } }],
      equation: `AO → A`,
      energy_per_atom: -0.1,
      driving_force: -0.005,
    } as unknown as SynthesisReaction
    const rivals = [
      { phase: { formula: `A2O3` }, driving_force: -0.001 },
    ] as unknown as CompetingPhase[]
    const selectivity_of = (competitors: CompetingPhase[], selectivity_margin: number) =>
      score_route(
        reaction,
        {
          target_driving_force: -0.005,
          inverse_hull_energy: 0.05,
          competitors,
          selectivity_margin,
          n_more_favorable: 0,
          target_is_most_favorable: true,
          interfaces: [],
        },
        { score: 0.8, notes: [] },
        DEFAULT_SCORE_WEIGHTS,
      ).breakdown.selectivity
    expect(selectivity_of([], -0.005)).toBeCloseTo(3, 12)
    expect(selectivity_of(rivals, -0.004)).toBeCloseTo(3 * (0.004 / 0.104), 12)
  })

  const reaction_of = (formulas: string[], energy = -0.05, e_above_hull = 0) =>
    ({
      reactants: formulas.map((formula) => ({
        phase: {
          formula,
          composition: parse_composition(formula),
          is_gas: [`O2`, `CO2`].includes(formula),
          e_above_hull,
        },
      })),
      energy_per_atom: energy,
      driving_force: energy,
    }) as unknown as SynthesisReaction

  // oxfmt-ignore
  test.each([
    [[`TiO2`], -0.05, 0.1, 0, { selectivity: 1, inverse_hull: 0.5, driving_force: 0.25, competition: 0, simplicity: 1 }],
    [[`TiO2`, `BaO`], -0.3, -0.1, 1, { selectivity: 1, inverse_hull: -0.5, driving_force: 1, competition: -1 / 3, simplicity: 1 / 2 }],
    // gases cost no simplicity, an uphill reaction loses both energy terms
    [[`TiO2`, `BaO`, `O2`], 0.05, 0, 5, { selectivity: -1, inverse_hull: 0, driving_force: -0.5, competition: -1, simplicity: 1 / 2 }],
  ])(`score_route terms of %j at %f eV/atom`, (formulas, energy, inverse_hull_energy, n_more_favorable, expected) => {
    const weights = { selectivity: 7, inverse_hull: 6, driving_force: 5, competition: 4, practicality: 3, simplicity: 2 }
    const { score, breakdown } = score_route(
      reaction_of(formulas, energy),
      { target_driving_force: energy, inverse_hull_energy, competitors: [], selectivity_margin: energy, n_more_favorable, target_is_most_favorable: true, interfaces: [] },
      { score: 0.8, notes: [] },
      weights,
    )
    const terms = { ...expected, practicality: 0.8 }
    const weighted = Object.entries(weights).map(([key, weight]) => [key, weight * terms[key as keyof typeof terms]] as const)
    expect(breakdown).toStrictEqual(
      Object.fromEntries(weighted.map(([key, value]) => [key, expect.closeTo(value, 12)])),
    )
    expect(score).toBeCloseTo(weighted.reduce((sum, [, value]) => sum + value, 0), 12)
  })

  // oxfmt-ignore
  test.each([
    [`a benign oxide`, [`TiO2`], 0, 1],
    [`one hazard`, [`BaCO3`], 0, 0.9],
    [`hygroscopic, air-sensitive and two hazards`, [`BaO`], 0, 0.4],
    [`three hazards count as two`, [`P2S5`], 0, 0.55],
    [`the mean over solids`, [`TiO2`, `BaCO3`], 0, 0.95],
    [`not in the library`, [`Ba3Ti2`], 0, 0.3],
    [`not in the library and metastable`, [`Ba3Ti2`], 0.01, 0.2],
    [`oxygen uptake`, [`TiO2`, `O2`], 0, 0.9],
    [`uptake of another gas`, [`TiO2`, `CO2`], 0, 0.75],
    [`a metal on its own`, [`Al`], 0, 1],
    [`a metal burning in oxygen`, [`Al`, `O2`], 0, 0.2],
    [`no less than 0`, [`Na`, `CO2`], 0, 0],
  ])(`practicality of %s`, (_name, formulas, e_above_hull, expected) => {
    const { score } = assess_practicality(reaction_of(formulas, -0.1, e_above_hull))
    expect(score).toBeCloseTo(expected, 12)
  })
})

describe(`temperature dependence`, () => {
  // Lower bound of CaCO3 → CaO + CO2's downhill window: gas release is downhill above it
  const decomposition_onset = (
    pressure: number,
    cache: ReturnType<typeof create_thermo_cache>,
  ): number => {
    const conditions = {
      temperature: 300,
      open_species: [`CO2` as const],
      partial_pressures: { CO2: pressure },
    }
    const phase_set = prepare_phase_set(ca_c_o, conditions)
    const gases = phase_set.phases.filter((phase) => phase.is_gas)
    const balanced = balance(
      [find(phase_set.phases, `CaCO3`)],
      find(phase_set.phases, `CaO`),
      gases,
    )
    const energy_at = reaction_energy_at_temperature(balanced, gases, [`CO2`], conditions)
    const cached = reaction_energy_at_temperature(balanced, gases, [`CO2`], conditions, cache)
    const temperatures = Array.from({ length: 2001 }, (_, idx) => idx)
    expect(temperatures.map(cached)).toStrictEqual(temperatures.map(energy_at))
    expect(energy_at(300)).toBeCloseTo(balanced.energy_per_fu, 9)
    const windows = downhill_windows(energy_at)
    expect(windows).toHaveLength(1)
    expect(windows[0][1]).toBe(2000) // open towards high T
    return windows[0][0]
  }

  test(`CaCO3 decomposition onset drops with CO2 partial pressure`, () => {
    const cache = create_thermo_cache()
    const onset_1bar = decomposition_onset(1, cache)
    const onset_air = decomposition_onset(4e-4, cache)
    expect(onset_air).toBeLessThan(onset_1bar)
    // Experiment: ~1170 K at 1 bar CO2; raw PBE formation energies put it a few hundred K lower
    expect(onset_1bar).toBeGreaterThan(600)
    expect(onset_1bar).toBeLessThan(1500)
  })

  test.each<[string, (temp: number) => number, [number, number][], string]>([
    [`always`, () => -1, [[0, 2000]], `downhill at every temperature from 0 to 2000 K`],
    [`never`, () => 1, [], `never downhill between 0 and 2000 K`],
    [`gas release`, (temp) => 500 - temp, [[501, 2000]], `downhill from 501 K`],
    [`gas uptake`, (temp) => temp - 1480, [[0, 1479]], `downhill up to 1479 K`],
    [
      `both`,
      (temp) => (temp - 800) * (temp - 1300),
      [[801, 1299]],
      `downhill from 801 to 1299 K`,
    ],
  ])(`downhill_windows: %s`, (_label, energy_at, windows, text) => {
    expect(downhill_windows(energy_at)).toStrictEqual(windows)
    expect(describe_downhill_windows(windows)).toBe(text)
  })

  // Oxidation takes O2 up, so ΔE rises with T: CoO + O2 → Co3O4 is uphill at 1500 K but
  // downhill below some upper bound
  test(`gas-consuming routes report an upper temperature limit`, () => {
    const entries = [
      make_phase({ Co: 1 }, 0, { entry_id: `Co` }),
      make_phase({ O: 1 }, 0, { entry_id: `O` }),
      make_phase({ Co: 1, O: 1 }, -1.2, { entry_id: `CoO` }),
      // 6 CoO + O2 -> 2 Co3O4 is downhill while μ_O > -1.55 eV/atom (21 kPa O2: ~1280 K)
      make_phase({ Co: 3, O: 4 }, -1.25, { entry_id: `Co3O4` }),
    ]
    const plan_at = (temperature: number, target = `Co3O4`, precursor = `CoO`) =>
      plan_synthesis({
        entries,
        target,
        max_precursors: 1,
        precursors: { only_common: false, allow: [precursor] },
        conditions: { temperature, open_species: [`O2`] },
      })
    const [hot] = plan_at(1500).routes
    expect(hot.reaction.equation).toBe(`6 CoO + O2 → 2 Co3O4`)
    expect(hot.reaction.energy_per_atom).toBeGreaterThan(0)
    // nothing competes, yet an uphill target is no favorable product either
    expect(hot.selectivity).toMatchObject({ competitors: [], target_is_most_favorable: false })
    // the energy the route shows as its ΔE, per atom of the target though it releases O2
    const [{ reaction, rationale }] = plan_at(300, `CoO`, `Co3O4`).routes
    expect(reaction.driving_force).toBeLessThan(0.9 * reaction.energy_per_atom)
    expect(rationale[0]).toContain(
      `Uphill at these conditions (${format_mev(reaction.energy_per_atom)})`,
    )
    const upper = hot.thermodynamics.downhill_windows[0][1]
    expect(upper).toBeGreaterThan(300)
    expect(upper).toBeLessThan(1500)
    // the requested temperature only picks a point on the same window
    for (const route of [hot, plan_at(300).routes[0]])
      expect(route.thermodynamics.downhill_windows).toStrictEqual([[0, upper]])
    expect(format_recipe_text(hot)).toContain(`Downhill window: downhill up to ${upper} K`)
  })
})

describe(`plan_synthesis`, () => {
  const base_request: SynthesisPlanRequest = {
    entries: ba_ti_c_o,
    target: `BaTiO3`,
    conditions: { temperature: 1200, open_species: [`O2`, `CO2`] },
    max_routes: 100,
  }

  test(`ranks the textbook BaCO3 + TiO2 route first and flags Ba2TiO4 on the BaO + TiO2 line`, () => {
    const provider = get_default_gas_provider()
    const mean = vi.spyOn(provider, `get_standard_chemical_potential`)
    const plan = plan_synthesis(base_request)
    const cached_calls = mean.mock.calls.length
    mean.mockClear()
    // an explicit gas provider and the progress-capable kernel both reproduce the plan exactly
    const progress: SynthesisPlanProgress[] = []
    const with_provider = { ...base_request.conditions, gas_provider: provider }
    expect(
      plan_synthesis(
        { ...base_request, conditions: with_provider },
        { on_progress: (update) => progress.push(update) },
      ),
    ).toStrictEqual(plan)
    expect(mean.mock.calls.length).toBeGreaterThan(cached_calls)
    mean.mockRestore()
    expect(progress[0]).toStrictEqual({ stage: `preparing`, current: 0, total: 1 })
    expect(progress.some((update) => update.stage === `direct_routes`)).toBe(true)
    expect(progress.at(-1)).toStrictEqual({ stage: `ranking`, current: 1, total: 1 })
    expect(plan.chemical_system).toBe(`Ba-C-O-Ti`)
    expect(plan.target.formula).toBe(`BaTiO3`)
    expect(plan.target_stability.is_stable).toBe(true)
    expect(plan.precursor_pool.map((phase) => phase.formula)).toStrictEqual(
      expect.arrayContaining([`BaCO3`, `BaO`, `TiO2`]),
    )
    const [best] = plan.routes
    const kept = plan.routes[1]
    expect(
      plan_synthesis({
        ...base_request,
        max_routes: 1,
        keep_route_ids: [best.id, kept.id, `missing`],
      }).routes.map(({ id: identifier }) => identifier),
    ).toStrictEqual([best.id, kept.id])
    expect(best.reaction.equation).toBe(`BaCO3 + TiO2 → BaTiO3 + CO2`)
    expect(best.thermodynamics.gas_exchange.CO2).toBeCloseTo(1, 9)
    expect(best.thermodynamics.downhill_windows[0][0]).toBeGreaterThan(0) // CO2 release
    for (const { phase } of [...best.reaction.reactants, ...best.reaction.products])
      expect(plan.phases).toContainEqual(phase)
    // Ba2TiO4 is the experimentally observed intermediate of this reaction
    expect(best.selectivity.competitors[0].phase.formula).toBe(`Ba2TiO4`)
    expect(best.recipe.assumptions.temperature_K).toBe(``)
    expect(best.recipe.guidance.join(` `)).toContain(`BaCO3`)

    const oxide_route = plan.routes.find(
      (route) => route.reaction.equation === `BaO + TiO2 → BaTiO3`,
    )
    expect(oxide_route?.selectivity.competitors[0].phase.formula).toBe(`Ba2TiO4`)
    expect(oxide_route?.selectivity.competitors[0].more_favorable_than_target).toBe(true)
    expect(oxide_route?.rationale.join(` `)).toMatch(/Ba2TiO4/)

    // Every candidate set is either a route or counted in exactly one rejection bucket
    const n_rejected = Object.values(plan.rejected).reduce((sum, count) => sum + count, 0)
    expect(plan.routes.length + n_rejected).toBe(plan.n_candidates)
    // Scores are sorted and the breakdown sums to the score
    for (const [idx, route] of plan.routes.entries()) {
      if (idx > 0) expect(route.score).toBeLessThanOrEqual(plan.routes[idx - 1].score)
      const total = Object.values(route.score_breakdown).reduce((sum, value) => sum + value, 0)
      expect(total).toBeCloseTo(route.score, 9)
    }

    // format_plan_text is compact and carries the decisive numbers
    const text = format_plan_text(plan, 3)
    expect(text).toContain(`Synthesis plan for BaTiO3`)
    expect(text).toContain(`1. BaCO3 + TiO2 → BaTiO3 + CO2`)
    expect(text).toMatch(/inverse hull \d+ meV\/atom/)
    expect(text).toMatch(/ΔE = -?\d+ meV\/atom/)
    expect(text).toContain(`Calculated recipe for 1 g`)
    expect(text).toMatch(/Precursor: [\d.]+ g BaCO3/)
    expect(text).toContain(`more routes in the structured result`)
    expect(text.length).toBeLessThan(6000)
    const [iface] = best.selectivity.interfaces
    expect(describe_interface({ ...iface, first_product: null })).toBe(`TiO2|BaCO3 → nothing`)
  })

  test(`recipe masses balance and scale with target mass`, () => {
    const plan = plan_synthesis({ ...base_request, target_mass_g: 2.5 })
    const { recipe } = plan.routes[0]
    expect(recipe.target_mass_g).toBe(2.5)
    const mass = expect_mass_balance(recipe)
    expect(mass(`target`)).toBe(2.5)
    expect(recipe.mass_loss_percent).toBeCloseTo(
      (100 * mass(`byproduct`)) / mass(`precursor`),
      9,
    )
    expect(Object.values(recipe.assumptions).every((value) => value === ``)).toBe(true)
    recipe.assumptions.hold_hours = `4`
    recipe.assumptions.source = `Lab protocol A`
    const scaled = build_route_recipe(plan.routes[0], 5)
    expect(scaled.recipe.items.map(({ mass_g }) => mass_g)).toStrictEqual(
      recipe.items.map(({ mass_g }) => 2 * mass_g),
    )
    expect(scaled.recipe.assumptions).toBe(recipe.assumptions)
    const text = format_recipe_text({ ...plan.routes[0], ...scaled })
    expect(text).toContain(`Hold (h): 4`)
    expect(text).toContain(`Protocol reference / rationale: Lab protocol A`)
    expect(text).toContain(`unreferenced`)
    expect(text).toContain(`BaCO3: approximate decomposition 1630 K`)
    expect(text).toContain(`BaCO3: hazards — toxic`)
    const oxide = plan.routes.find(
      (route) => route.reaction.equation === `BaO + TiO2 → BaTiO3`,
    )
    expect(oxide?.recipe.guidance).toStrictEqual([
      `BaO: approximate melting point 2196 K`,
      `BaO: hygroscopic`,
      `BaO: air-sensitive`,
      `BaO: hazards — toxic, corrosive`,
      `BaO: BaCO3 is the practical Ba source.`,
      `TiO2: approximate melting point 2116 K`,
      `TiO2: Anatase converts to rutile above ~900 K; both work as precursors.`,
    ])
    expect(text).not.toMatch(/ball-mill 30 min|3–5 K\/min|6–12 h/)
    for (const invalid_mass of [0, -1, Number.NaN, Infinity]) {
      expect(() =>
        build_recipe(plan.routes[0].reaction, plan.routes[0].thermodynamics, invalid_mass),
      ).toThrow(/Target mass/)
    }
    expect(plan.routes[0].thermodynamics.atmosphere).toBe(`releases CO2`)
  })

  test.each([
    [300, {}, `300 K; closed system`],
    [900, { O2: 0.21, CO2: 1 }, `900 K; O2: 0.21 bar, CO2: 1 bar`],
  ])(`format_model_conditions(%i K, %o) = %s`, (temperature, partial_pressures, expected) => {
    expect(format_model_conditions({ temperature, partial_pressures })).toBe(expected)
  })

  test.each([
    [{}, `no net gas exchange`],
    [{ CO2: 0 }, `no net gas exchange`],
    [{ O2: -1 }, `consumes O2`],
    [{ O2: -1, CO2: 2 }, `consumes O2; releases CO2`],
  ])(`describe_atmosphere(%o) = %s`, (exchange, expected) => {
    expect(describe_atmosphere(exchange)).toBe(expected)
  })

  test(`closed 0 K planning of LiCoO2 finds no routes; carbonates need open species`, () => {
    const closed = plan_synthesis({ entries: li_co_c_o, target: `LiCoO2`, max_routes: 100 })
    expect(closed.routes).toStrictEqual([])
    expect(closed.conditions.open_species).toStrictEqual([])
    const open = plan_synthesis({
      entries: li_co_c_o,
      target: `LiCoO2`,
      conditions: { temperature: 1100, open_species: [`O2`, `CO2`] },
      max_routes: 100,
    })
    const carbonate = open.routes.find((route) =>
      route.reaction.equation.startsWith(`4 CoO + 2 Li2CO3`),
    )
    expect(carbonate?.reaction.equation).toBe(`4 CoO + 2 Li2CO3 + O2 → 4 LiCoO2 + 2 CO2`)
    expect(carbonate?.recipe.mass_loss_percent).toBeGreaterThan(10)
  })

  test(`two_step adds routes through intermediates with both steps reported`, () => {
    const plan = plan_synthesis({ ...base_request, two_step: true })
    const two_step = plan.routes.filter((route) => route.kind === `two_step`)
    expect(two_step.length).toBeGreaterThan(0)
    for (const route of two_step) {
      expect(route.intermediate_step).toBeDefined()
      // The intermediate made in step 1 is consumed in step 2
      const intermediate = route.intermediate_step?.reaction.products[0].phase.formula
      expect(route.reaction.reactants.map(({ phase }) => phase.formula)).toContain(
        intermediate,
      )
      expect(route.rationale[0]).toMatch(/Two-step route via/)
      for (const target_mass of [1, 2.5]) {
        const scaled = { ...route, ...build_route_recipe(route, target_mass) }
        const first = scaled.intermediate_step
        if (!first) throw new Error(`Missing first step`)
        const consumed = scaled.recipe.items.find(
          ({ phase, role }) => phase.formula === intermediate && role === `precursor`,
        )
        expect(first.recipe.target_mass_g).toBe(consumed?.mass_g)
        expect_mass_balance(first.recipe)
        first.recipe.assumptions.source = `Intermediate protocol`
        const text = format_recipe_text(scaled)
        expect(text).toContain(`Step 1: ${first.reaction.equation}`)
        expect(text).toContain(`Step 2: ${route.reaction.equation}`)
        expect(text).toContain(`Intermediate protocol`)
        expect(JSON.stringify(scaled)).toContain(JSON.stringify(first.recipe))
      }
    }
  })

  test(`a two-step route scores as its weaker step less the cost of a second firing`, () => {
    const { routes, weights } = plan_synthesis({
      ...base_request,
      two_step: true,
      scoring: { simplicity: 0.7 },
    })
    expect(weights).toStrictEqual({ ...DEFAULT_SCORE_WEIGHTS, simplicity: 0.7 })
    const first_is_weaker = new Set<boolean>()
    for (const { intermediate_step, score, score_breakdown } of routes) {
      const second = Object.values(score_breakdown).reduce((sum, value) => sum + value, 0)
      if (!intermediate_step) {
        expect(score).toBeCloseTo(second, 12)
        continue
      }
      const { reaction, selectivity } = intermediate_step
      const practicality = assess_practicality(reaction)
      const first = score_route(reaction, selectivity, practicality, weights).score
      expect(score).toBeCloseTo(Math.min(first, second) - 0.7, 12)
      first_is_weaker.add(first < second)
    }
    expect(first_is_weaker.size).toBe(2)
    const scores = routes.map(({ score }) => score)
    expect(scores).toStrictEqual(scores.toSorted((score_a, score_b) => score_b - score_a))
  })

  test(`max_e_above_hull and max_elements limit the precursor pool`, () => {
    const pool_of = (precursors: SynthesisPlanRequest[`precursors`]) =>
      plan_synthesis({
        ...base_request,
        precursors: { only_common: false, ...precursors },
      }).precursor_pool.map(({ formula }) => formula)
    const n_elements = (formula: string) => Object.keys(parse_composition(formula)).length
    const loose = pool_of({ max_e_above_hull: 0.2, max_elements: 3 })
    const strict = pool_of({ max_e_above_hull: 0, max_elements: 3 })
    expect(strict.length).toBeLessThan(loose.length)
    expect(loose).toStrictEqual(expect.arrayContaining(strict))
    // the library's own compounds are exempt: BaCO3 has three elements
    for (const [max_elements, pool] of [
      [2, pool_of({})],
      [1, pool_of({ max_elements: 1 })],
    ] as const) {
      const larger = pool.filter((formula) => n_elements(formula) > max_elements)
      expect(larger).toContain(`BaCO3`)
      expect(larger.every((formula) => lookup_precursor_info(formula))).toBe(true)
    }
    expect(
      loose.some((formula) => n_elements(formula) === 3 && !lookup_precursor_info(formula)),
    ).toBe(true)
  })

  test(`precursor filters: allow, block, only_common, max_precursors`, () => {
    const allowed = plan_synthesis({ ...base_request, precursors: { allow: [`BaO`, `TiO2`] } })
    expect(allowed.precursor_pool.map((phase) => phase.formula).toSorted()).toStrictEqual([
      `BaO`,
      `TiO2`,
    ])
    expect(allowed.routes.map((route) => route.reaction.equation)).toStrictEqual([
      `BaO + TiO2 → BaTiO3`,
    ])

    const blocked = plan_synthesis({ ...base_request, precursors: { block: [`BaCO3`] } })
    expect(blocked.routes.every((route) => !route.reaction.equation.includes(`BaCO3`))).toBe(
      true,
    )

    const everything = plan_synthesis({ ...base_request, precursors: { only_common: false } })
    expect(everything.precursor_pool.length).toBeGreaterThan(allowed.precursor_pool.length + 2)

    const single = plan_synthesis({ ...base_request, max_precursors: 1 })
    expect(single.routes).toStrictEqual([])
    expect(single.warnings.some((warning) => warning.includes(`matches no phase`))).toBe(false)
    const bogus = plan_synthesis({
      ...base_request,
      precursors: { allow: [`Xx9`, `Xx9`], block: [`Xx9`] },
    })
    // repeated causes give one warning each
    expect(new Set(bogus.warnings).size).toBe(bogus.warnings.length)
    expect(bogus.warnings.some((warning) => warning.includes(`matches no phase`))).toBe(true)
  })

  test(`polymorph targets and metastable targets are warned about`, () => {
    const { by_id, phases } = prepare_phase_set(ba_ti_c_o)
    const ground = phases.find((phase) => phase.formula === `BaTiO3`)
    const polymorph = [...by_id.values()].find(
      (phase) => phase.formula === `BaTiO3` && phase.id !== ground?.id,
    )
    if (!polymorph) throw new Error(`fixture has no BaTiO3 polymorph`)
    const plan = plan_synthesis({ ...base_request, target: polymorph.id })
    expect(plan.target.id).toBe(polymorph.id)
    expect(plan.warnings.join(` `)).toMatch(/higher-energy polymorph/)
    expect(plan.target_stability.is_stable).toBe(false)
    expect(
      plan.target_stability.decomposition.map(({ phase }) => phase.formula),
    ).toStrictEqual([`BaTiO3`])
    // The displaced ground state forms from the same mixture with a larger driving force, so
    // it competes with the polymorph on every route (it was dropped from the competitors)
    expect(plan.routes.length).toBeGreaterThan(0)
    for (const { selectivity } of plan.routes) {
      const rival = selectivity.competitors.find(({ phase }) => phase.id === ground?.id)
      expect(rival?.more_favorable_than_target).toBe(true)
      expect(selectivity.target_is_most_favorable).toBe(false)
    }
    // Nothing else reaches an elemental target's composition: it is its own hull vertex
    const elemental = plan_synthesis({ entries: toy_entries, target: `Ti` }).target_stability
    expect(elemental).toMatchObject({ e_above_hull: 0, is_stable: true })
  })

  test.each([
    [{ entries: [] }, /entries must be/],
    [{ target: `` }, /target must be a non-empty string/],
    [{ max_precursors: 7 }, /max_precursors/],
    [{ target: `NaCl` }, /matches no entry id or formula/],
    // open O2 displaces the elemental O solid: a clear error, not a TypeError on undefined
    [
      { entries: toy_entries, target: `O`, conditions: { open_species: [`O2`] } },
      /Target O is replaced by open O2 at these conditions/,
    ],
    // a CO2 solid id: open CO2 gas keeps the formula, so the solid has no slot to take
    [
      { entries: ba_ti_c_o, target: `agm003212195`, conditions: { open_species: [`CO2`] } },
      /Target CO2 is replaced by open CO2 at these conditions/,
    ],
    // open gases that react with each other are a free-energy source of their own: name the
    // reaction instead of failing with "Inverse hull LP unbounded"
    [
      {
        entries: li_co_c_o,
        target: `LiCoO2`,
        conditions: { temperature: 1000, open_species: [`O2`, `CO`, `CO2`] },
      },
      /not in equilibrium at these conditions: O2 \+ 2 CO → 2 CO2 releases 730 meV\/atom, so LiCoO2 has no open-system hull/,
    ],
    [
      {
        entries: li_co_c_o,
        target: `LiCoO2`,
        conditions: { open_species: [`H2`, `O2`, `H2O`] },
      },
      /2 H2 \+ O2 → 2 H2O releases 825 meV\/atom/,
    ],
    // a gas condensing into a solid of its own elements (Boudouard carbon at 0 K)
    [
      { entries: li_co_c_o, target: `LiCoO2`, conditions: { open_species: [`CO`, `CO2`] } },
      /2 CO → C \+ CO2 releases 615 meV\/atom/,
    ],
    [{ conditions: { temperature: -1 } }, /conditions.temperature/],
    [{ conditions: { temperature: 2001 } }, /conditions.temperature/],
    [{ conditions: { open_species: [`Ar`] } }, /unsupported Ar/],
    [{ conditions: { partial_pressures: { O2: 0 } } }, /partial_pressures.O2/],
    [{ conditions: { partial_pressures: { Ar: 1 } } }, /unknown property Ar/],
    [{ precursors: { max_e_above_hull: -0.1 } }, /max_e_above_hull/],
    [{ precursors: { max_elements: 1.5 } }, /max_elements must be an integer/],
    [{ scoring: { selectivity: -1 } }, /scoring.selectivity/],
    [{ scoring: { mystery: 1 } }, /unknown property mystery/],
    [{ max_routes: 0 }, /max_routes/],
    [{ max_routes: 201 }, /max_routes/],
    [{ max_routes: 1.5 }, /max_routes must be an integer/],
    [{ keep_route_ids: [3] }, /keep_route_ids must be an array of strings/],
    [{ target_mass_g: 0 }, /target_mass_g/],
    [{ two_step: `yes` }, /two_step must be a boolean/],
    [{ mystery: true }, /unknown property mystery/],
  ])(`rejects invalid request override %o`, (override, message) => {
    expect(() =>
      plan_synthesis({ ...base_request, ...override } as SynthesisPlanRequest),
    ).toThrow(message)
  })
})

test(`agent request schema covers the request type and the tool definition is well-formed`, () => {
  const request_keys: (keyof Omit<SynthesisPlanRequest, `entries`>)[] = [
    `target`,
    `precursors`,
    `conditions`,
    `max_precursors`,
    `two_step`,
    `scoring`,
    `max_routes`,
    `keep_route_ids`,
    `target_mass_g`,
  ]
  expect(Object.keys(SYNTHESIS_PLAN_REQUEST_SCHEMA.properties).toSorted()).toStrictEqual(
    request_keys.toSorted(),
  )
  expect(SYNTHESIS_PLANNER_TOOL.name).toBe(`plan_synthesis`)
  expect(SYNTHESIS_PLANNER_TOOL.input_schema).toBe(SYNTHESIS_PLAN_REQUEST_SCHEMA)
  expect(structuredClone(SYNTHESIS_PLAN_REQUEST_SCHEMA)).toStrictEqual(
    SYNTHESIS_PLAN_REQUEST_SCHEMA,
  )
})

test(`precursor library formulas parse, keys are unique and lookups ignore ordering and formula-unit multiples`, () => {
  const keys = PRECURSOR_LIBRARY.map((info) => precursor_key(info.formula))
  expect(new Set(keys).size).toBe(keys.length)
  expect(lookup_precursor_info(`HLiO`)?.formula).toBe(`LiOH`)
  expect(lookup_precursor_info(`LiO`)?.formula).toBe(`Li2O2`)
  expect(lookup_precursor_info(`O2Ti`)?.name).toBe(`titanium dioxide`)
  expect(lookup_precursor_info(`Xx9`)).toBeNull()
  expect(lookup_precursor_info(`BaTiO3`)).toBeNull()
})

// Lookups are cached per formula string, bounded so arbitrary inputs can't accumulate forever
test(`precursor lookup cache clears past 4096 distinct formulas`, () => {
  const cleared_sizes: number[] = []
  const original_clear = Map.prototype.clear
  const clear = vi.spyOn(Map.prototype, `clear`).mockImplementation(function (
    this: Map<unknown, unknown>,
  ) {
    cleared_sizes.push(this.size)
    original_clear.call(this)
  })
  for (let idx = 0; idx < 4100; idx++) lookup_precursor_info(`Li${idx + 2}O`)
  clear.mockRestore()
  expect(cleared_sizes).toContain(4096)
  expect(lookup_precursor_info(`HLiO`)?.formula).toBe(`LiOH`) // still correct after a clear
})

// A slice point on the full hull is its reacting mixture (precursors plus consumed gas, the basis
// of driving_force) at the reactants' mean E_form plus the driving force, so it lands where that
// mixture reacts to: the products (incl. released gas), else each phase itself
// Atom-weighted mean of reaction species as the mark they make on the full hull
const mark_of = (species: ReactionSpecies[]) => {
  const atoms = species.map(({ phase, coefficient }) => coefficient * phase.n_atoms_per_fu)
  const total = atoms.reduce((sum, count) => sum + count, 0)
  const composition: Record<string, number> = {}
  let e_form = 0
  for (const [idx, { phase }] of species.entries()) {
    e_form += (atoms[idx] / total) * phase.energy_per_atom
    for (const [element, amount] of Object.entries(phase.composition))
      composition[element] =
        (composition[element] ?? 0) + (atoms[idx] / total) * (amount / phase.n_atoms_per_fu)
  }
  // a few O(1) f64 terms per path: measured max |Δe_form| 8.9e-16, |Δx| 1.1e-16
  const close = (val: number) => expect.closeTo(val, 12)
  return {
    composition: Object.fromEntries(
      Object.entries(composition).map(([el, val]) => [el, close(val)]),
    ),
    e_form: close(e_form),
    label: species[0].phase.formula,
  }
}

test.each([
  [`closed`, `BaO + TiO2 → BaTiO3`, ba_ti_o, { open_species: [] }],
  // regression: the consumed O2 was left out, placing BaTiO3 at BaTiO, -4.1291 eV/atom
  [`O2 uptake`, `BaO + Ti + O2 → BaTiO3`, ba_ti_o, { open_species: [`O2`], temperature: 300 }],
  [`CO2 release`, `BaCO3 + TiO2 → BaTiO3 + CO2`, ba_ti_c_o, { open_species: [`CO2`] }],
] as const)(
  `reaction slice on the full hull, %s: %s`,
  (label, equation, entries, conditions) => {
    const plan = plan_synthesis({
      entries,
      target: `BaTiO3`,
      conditions: { ...conditions, open_species: [...conditions.open_species] },
    })
    const route = plan.routes.find(({ reaction }) => reaction.equation === equation)
    if (!route) throw new Error(`no ${equation} in ${plan.routes.map(({ id }) => id)}`)
    const solids = solid_reactants(route.reaction)
    const lines = reaction_slice_lines(route).map(({ from, to }) => [from.label, to.label])
    expect(lines).toStrictEqual([solids.map(({ phase }) => phase.formula)])
    const [corners, target, competitors] = [
      solids.map(({ phase }) => mark_of([{ phase, coefficient: 1 }])),
      mark_of(route.reaction.products),
      route.selectivity.competitors.map(({ phase }) => mark_of([{ phase, coefficient: 1 }])),
    ]
    const marks = reaction_slice_points(route).map((point) =>
      slice_point_on_hull(route, point),
    )
    expect(marks.slice(0, solids.length + 1)).toStrictEqual([...corners, target])
    // without gas release, every competitor lands on its own phase
    if (label !== `CO2 release`) {
      expect(competitors.map(({ label: formula }) => formula)).toContain(`Ba2TiO4`)
      expect(marks.slice(solids.length + 1)).toStrictEqual(competitors)
    }
    if (label === `O2 uptake`) {
      const { composition, e_form } = marks[solids.length]
      const close = (val: number) => expect.closeTo(val, 4)
      expect(composition).toStrictEqual({ Ba: close(0.2), O: close(0.6), Ti: close(0.2) })
      expect(e_form).toBeCloseTo(-3.4936, 4)
    }
  },
)
