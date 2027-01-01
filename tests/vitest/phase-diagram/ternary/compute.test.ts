import type { PhaseData } from '#lib/convex-hull/types.ts'
import type { Vec2 } from '#lib/math.ts'
import { get_default_gas_provider } from '#lib/convex-hull/gas-thermodynamics.ts'
import { compute_ternary_phase_diagram_async } from '#lib/phase-diagram/ternary/async-compute.svelte.ts'
import {
  compute_section,
  compute_ternary_phase_diagram,
  create_section_evaluator,
  decompose_composition,
  decompose_phase,
  format_reaction,
  prepare_diagram,
  prism_composition,
  prism_position,
} from '#lib/phase-diagram/ternary/compute.ts'
import type {
  TernaryPhaseDiagram,
  TernaryPhaseDiagramOptions,
} from '#lib/phase-diagram/ternary/types.ts'
import { beforeAll, describe, expect, test, vi } from 'vite-plus/test'
import { load_json, make_phase } from '../../test-fixtures.ts'
import { toy_elements, toy_entries, toy_temps } from './fixtures.ts'

const labels = (diagram: Pick<TernaryPhaseDiagram, `phases`>, idxs: number[]) =>
  idxs.map((idx) => diagram.phases[idx].label).toSorted()
const reactions = (diagram: TernaryPhaseDiagram, idx: number) =>
  diagram.events[idx].reactions.map((rxn) => format_reaction(diagram, rxn)).toSorted()
// Sections from the cached evaluator must match from-scratch hulls (outside the bisection
// tolerance around transitions)
const expect_evaluator_matches = (
  entries: PhaseData[],
  diagram: TernaryPhaseDiagram,
  temps: number[],
) => {
  const model = prepare_diagram(entries, { elements: diagram.elements })
  const evaluator = create_section_evaluator(model, diagram)
  for (const temperature of temps) {
    const [fast, slow] = [
      evaluator.section_at(temperature),
      compute_section(model, temperature),
    ]
    expect(fast.stable).toStrictEqual(slow.stable)
    expect(fast.edges).toStrictEqual(slow.edges)
    const max_diff = Math.max(
      ...slow.e_above_hull.map((val, idx) =>
        Number.isNaN(val)
          ? Number(!Number.isNaN(fast.e_above_hull[idx]))
          : Math.abs(val - fast.e_above_hull[idx]),
      ),
    )
    expect(max_diff).toBeLessThan(1e-9)
  }
}
// Replaying the events must reproduce every sampled stable set (re-anchored after a data gap)
const expect_events_consistent = (diagram: TernaryPhaseDiagram) => {
  let [stable, event_idx]: [number[] | null, number] = [null, 0]
  for (const section of diagram.sections) {
    while (diagram.events[event_idx]?.temperature < section.temperature)
      stable = diagram.events[event_idx++].stable_after
    if (section.stable.length === 0) stable = null
    else if (stable) expect(section.stable).toStrictEqual(stable)
    else stable = section.stable
  }
  for (const [idx, windows] of diagram.stability_windows.entries()) {
    for (const [lower, upper] of windows) expect(upper).toBeGreaterThan(lower)
    expect(windows.length > 0).toBe(
      diagram.sections.some((section) => section.stable.includes(idx)),
    )
  }
}

describe(`prepare_diagram`, () => {
  test(`orders corners, appends synthetic elements and places phases`, () => {
    const model = prepare_diagram(toy_entries, { elements: toy_elements })
    const phase_labels = model.phases.map((entry) => entry.label)
    expect(phase_labels).toStrictEqual([`NaLi`, `KLi`, `KNa`, `KNaLi`, `Li`, `Na`, `K`])
    expect(model.phases[4]).toMatchObject({
      xy: [1, 0],
      is_element: true,
      entry: { entry_id: `synthetic-element:Li` },
    })
    for (const frac of model.phases[3].barycentric) expect(frac).toBeCloseTo(1 / 3, 12)
    expect(model.phases[3].n_atoms).toBe(3)
    expect(model.t_range).toStrictEqual([300, 1500])
    expect(prepare_diagram(toy_entries).elements).toStrictEqual([`K`, `Na`, `Li`]) // electronegativity
  })

  test(`an enabled compound gas joins as a phase and keeps its formula's entries off the hull`, () => {
    // oxfmt-ignore
    const compositions: Record<string, number>[] = [{ Li: 1 }, { C: 1 }, { O: 1 }, { C: 1, O: 2 }]
    const entries = compositions.map((comp, idx) => make_phase(comp, idx === 3 ? -1 : 0))
    const gas_config = { enabled_gases: [`CO2` as const, `O2` as const] }
    const model = prepare_diagram(entries, {
      elements: [`Li`, `C`, `O`],
      free_energy: { gas_config },
    })
    // O2 is elemental: it shifts the O reference instead of adding a phase
    const gas = {
      composition: { C: 1, O: 2 },
      gas: `CO2`,
      entry_id: `gas:CO2`,
      name: `CO2 gas`,
    }
    expect(model.phases.slice(4).map(({ entry }) => entry)).toStrictEqual([
      expect.objectContaining({ ...gas, reduced_formula: `CO2` }),
    ])
    expect(model.in_hull).toStrictEqual([true, true, true, false, true])
  })

  // oxfmt-ignore
  test.each([
    [[make_phase({ Li: 1, Na: 1 }, -0.5)], undefined, /exactly 3 elements, got 2/],
    [[make_phase({ Li: 1, Na: 1, K: 1, Rb: 1 }, -0.5)], undefined, /exactly 3 elements, got 4/],
    [[...toy_entries, make_phase({ Rb: 1 }, 0)], toy_elements, /outside the Li-Na-K system/],
    [[{ composition: {}, energy: 0 }], toy_elements, /no recognizable elements/],
    [
      // absolute computed energies for Li and Na, no K entry: a 0 eV K corner would be meaningless
      [
        make_phase({ Li: 1 }, -1.9),
        make_phase({ Na: 1 }, -1.3),
        make_phase({ Li: 1, K: 1 }, -2),
      ],
      toy_elements,
      /No reference entry for K, while Li \(-1.9 eV\/atom\), Na \(-1.3 eV\/atom\) carry absolute energies/,
    ],
    [
      [...toy_entries, { composition: { Li: 2, K: 1 }, entry_id: `bare` }],
      toy_elements,
      /bare has no energy, energy_per_atom or e_form_per_atom/,
    ],
  ])(`rejects invalid systems (%#)`, (entries, elements, message) => {
    expect(() => prepare_diagram(entries, { elements })).toThrow(message)
  })
})

describe(`E_form-only entries`, () => {
  // no `energy`: E_form is all the data carries; the lowest-E_form unary is the reference,
  // whatever the entry order, and a polymorph sits at E_form + E_ref = 0.05 + 0 exactly
  test.each([`auto`, `static`] as const)(`%s mode uses e_form_per_atom as dG_f`, (mode) => {
    const entries = (
      [
        [{ Li: 1 }, 0.05, `Li-high`],
        [{ Li: 1 }, 0, `Li`],
        [{ Na: 1 }, 0, `Na`],
        [{ K: 1 }, 0, `K`],
        [{ Li: 1, Na: 1 }, -0.5, `LiNa`],
        [{ Na: 1, K: 1 }, -0.3, `NaK`],
      ] as const
    ).map(([composition, e_form_per_atom, entry_id]): PhaseData => ({
      composition,
      e_form_per_atom,
      entry_id,
    }))
    const model = prepare_diagram(entries, { elements: toy_elements, free_energy: { mode } })
    const section = compute_section(model, 500)
    expect(Array.from(section.dg_form)).toStrictEqual([0.05, 0, 0, 0, -0.5, -0.3])
    expect(section.stable).toStrictEqual([1, 2, 3, 4, 5])
  })

  test(`an E_form-only polymorph sits its E_form above absolute-energy references`, () => {
    const entries = [
      make_phase({ Li: 1 }, -1.9),
      make_phase({ Na: 1 }, -1.3),
      make_phase({ K: 1 }, -1),
      make_phase({ Li: 1, Na: 1 }, -3.6),
      { composition: { Li: 1 }, e_form_per_atom: 0.2, entry_id: `Li-polymorph` } as PhaseData,
    ]
    const options = { elements: toy_elements, free_energy: { mode: `static` } } as const
    const section = compute_section(prepare_diagram(entries, options), 500)
    expect(section.dg_form.at(-1)).toBeCloseTo(0.2, 12)
  })
})

describe(`compute_section`, () => {
  const model = prepare_diagram(toy_entries, { elements: toy_elements })

  test(`hull, hull distances and lever rule at 300 K and 1400 K`, () => {
    const low = compute_section(model, 300)
    expect(low.stable).toStrictEqual([0, 1, 2, 4, 5, 6])
    const asc = (lhs: number, rhs: number) => lhs - rhs
    const lexical = (lhs: number[], rhs: number[]) => `${lhs}`.localeCompare(`${rhs}`)
    expect(low.facets.map((facet) => facet.toSorted(asc)).toSorted(lexical)).toStrictEqual([
      [0, 1, 2],
      [0, 1, 4],
      [0, 2, 5],
      [1, 2, 6],
    ])
    expect(low.edges).toHaveLength(9)
    expect(low.e_above_hull[3]).toBeCloseTo(-0.35 - (-0.5 - 0.3 - 0.3) / 3, 10)
    expect(low.e_above_hull[0]).toBe(0)
    expect(decompose_phase(model, low, 3)?.phases).toStrictEqual([0, 1, 2])
    expect(decompose_phase(model, low, 0)).toStrictEqual({ phases: [0], fractions: [1] })
    const high = compute_section(model, 1400)
    expect(high.stable).toStrictEqual([1, 2, 3, 4, 5, 6])
    expect(high.e_above_hull[0]).toBeCloseTo(-0.5 + 0.0005 * 1100, 10)
    expect(decompose_phase(model, high, 0)).toStrictEqual({
      phases: [4, 5],
      fractions: [0.5, 0.5],
    })
    // Centroid of the A-AB-AC facet: equal thirds
    const centroid = [0, 1].map(
      (axis) =>
        (model.phases[4].xy[axis] + model.phases[0].xy[axis] + model.phases[1].xy[axis]) / 3,
    ) as [number, number]
    const result = decompose_composition(model, low, centroid)
    expect(result?.phases).toStrictEqual([0, 1, 4])
    for (const frac of result?.fractions ?? []) expect(frac).toBeCloseTo(1 / 3, 8)
    expect(decompose_composition(model, low, [2, 2])).toBeNull()
  })

  test(`edge cases: only elements, data range, exclude_from_hull`, () => {
    const elements_only = prepare_diagram(
      [make_phase({ Li: 1 }, -1), make_phase({ Na: 1 }, -1), make_phase({ K: 1 }, -1)],
      { elements: toy_elements },
    )
    expect(compute_section(elements_only, 500)).toMatchObject({
      facets: [[0, 1, 2]],
      e_above_hull: new Float64Array([0, 0, 0]),
    })
    const out_of_range = compute_section(model, 1500.5)
    expect(out_of_range.e_above_hull[0]).toBeNaN()
    expect(out_of_range.stable).not.toContain(0)
    const excluded = prepare_diagram(
      [...toy_entries, make_phase({ Li: 3, Na: 1 }, -5, { exclude_from_hull: true })],
      { elements: toy_elements },
    )
    const section = compute_section(excluded, 300)
    expect(section.stable).not.toContain(4)
    expect(section.e_above_hull[4]).toBeLessThan(0) // below a hull it is not part of
    // An excluded element neither anchors the hull (a synthetic corner does) nor sets the
    // formation-energy zero
    const excluded_li = prepare_diagram(
      [...toy_entries, make_phase({ Li: 1 }, -3, { exclude_from_hull: true })],
      { elements: toy_elements },
    )
    expect(excluded_li.phases).toHaveLength(8) // 4 toy + excluded Li + 3 synthetic corners
    const { stable, e_above_hull } = compute_section(excluded_li, 300)
    expect([stable, e_above_hull[4]]).toStrictEqual([[0, 1, 2, 5, 6, 7], -3])
  })
})

describe(`composition probes`, () => {
  const height = Math.sqrt(3) / 2
  test.each<[Vec2, boolean]>([
    [[0, 0], true],
    [[1, 0], true],
    [[0.5, height], true],
    [[0.4, 0.25], true],
    [[-0.01, 0], false],
    [[0.5, -0.01], false],
    [[0.2, 0.5], false], // past the left edge
  ])(`prism_composition inverts prism_position at %j (inside: %s)`, (coords_xy, inside) => {
    const [x, y, z] = prism_position(coords_xy, 0.3)
    expect(y).toBe(0.3)
    expect(prism_composition({ x, z })).toStrictEqual(
      inside ? coords_xy.map((val) => expect.closeTo(val, 12)) : null,
    )
  })

  test(`prism frame: centroid at the origin, triangle y along -z`, () => {
    expect(prism_position([0.5, height / 3])).toStrictEqual([0, 0, 0])
    expect(prism_position([0.5, height])[2]).toBeCloseTo(-2 * (height / 3), 12)
  })
})

describe(`compute_ternary_phase_diagram`, () => {
  const diagram = compute_ternary_phase_diagram(toy_entries, { elements: toy_elements })

  test(`samples, transitions, reactions and windows of the toy system`, () => {
    expect(diagram.temperatures).toStrictEqual(expect.arrayContaining(toy_temps))
    expect(diagram.sources).toStrictEqual([`tabulated`, `static`])
    expect(
      diagram.events.map((event) => [Math.round(event.temperature * 2) / 2, event.kind]),
    ).toStrictEqual([
      [400, `appear`],
      [850, `tie_line_flip`],
      [1300, `vanish`],
    ])
    expect(reactions(diagram, 0)).toStrictEqual([`NaLi + KLi + KNa → 2 KNaLi`])
    expect(reactions(diagram, 1)).toStrictEqual([
      `NaLi + KLi → KNaLi + Li`,
      `NaLi + KNa → KNaLi + Na`,
    ])
    expect(diagram.events[1]).toMatchObject({
      appeared: [],
      vanished: [],
      edges_removed: [
        [0, 1],
        [0, 2],
      ], // NaLi-KLi, NaLi-KNa
      edges_added: [
        [3, 4],
        [3, 5],
      ], // KNaLi-Li, KNaLi-Na
    })
    expect(reactions(diagram, 2)).toStrictEqual([`NaLi → Li + Na`])
    expect(
      diagram.stability_windows.map((windows) =>
        windows.map(([lower, upper]) => [Math.round(lower), Math.round(upper)]),
      ),
    ).toStrictEqual([
      [[300, 1300]],
      [[300, 1500]],
      [[300, 1500]],
      [[400, 1500]],
      [[300, 1500]],
      [[300, 1500]],
      [[300, 1500]],
    ])
    expect_events_consistent(diagram)
    expect_evaluator_matches(
      toy_entries,
      diagram,
      [300, 399, 401, 849, 851, 1000, 1299, 1301, 1500],
    )
  })

  test(`data gaps: a sweep wider than a tabulated reference stays consistent`, () => {
    // A flat Li table over 500-1100 K leaves the energetics alone but undefines the hull in
    // 300-500 and 1100-1500 K
    const li_tab = make_phase({ Li: 1 }, 0, {
      temperatures: [500, 800, 1100],
      free_energies: [0, 0, 0],
    })
    const entries = [...toy_entries, li_tab]
    const wide = compute_ternary_phase_diagram(entries, {
      elements: toy_elements,
      t_range: [300, 1500],
      n_samples: 7, // 300, 500, ..., 1500 plus the knots
    })
    const valid = (temp: number) => temp >= 500 && temp <= 1100
    for (const section of wide.sections)
      expect(section.stable.length > 0).toBe(valid(section.temperature))
    // The 850 K flip lies inside the gap-free range; the 400/1300 K events are out of data
    expect(wide.events.map((event) => Math.round(event.temperature))).toStrictEqual([850])
    expect(wide.stability_windows[3]).toStrictEqual([[500, 1100]]) // ABC: whole valid range
    expect_events_consistent(wide)
    expect_evaluator_matches(entries, wide, [300, 499, 500, 700, 849, 851, 1100, 1101, 1500])
  })

  test(`options: coarse grid without bisection, explicit range, progress, static data`, async () => {
    const coarse = compute_ternary_phase_diagram(toy_entries, {
      elements: toy_elements,
      event_tolerance: 0,
      temperatures: [300, 600, 900, 1200, 1500],
    })
    expect(coarse.events.map((event) => event.temperature)).toStrictEqual([450, 750, 1350])
    const seen: string[] = []
    const narrow = compute_ternary_phase_diagram(
      toy_entries,
      { elements: toy_elements, t_range: [500, 700], n_samples: 3 },
      ({ done, total }) => seen.push(`${done}/${total}`),
    )
    expect(narrow.temperatures).toStrictEqual([500, 600, 700])
    expect(seen).toStrictEqual([`1/3`, `2/3`, `3/3`])
    expect(narrow.events).toStrictEqual([])
    expect(narrow.stability_windows[3]).toStrictEqual([[500, 700]])
    // Both main-thread routes deliver progress and reject cancellation before doing work.
    for (const provider of [undefined, get_default_gas_provider()]) {
      const on_progress = vi.fn()
      const options: TernaryPhaseDiagramOptions = {
        elements: toy_elements,
        temperatures: [500, 600, 700],
        t_range: [500, 700],
        free_energy: { gas_config: { provider } },
      }
      const controller = new AbortController()
      const cancelled = compute_ternary_phase_diagram_async(toy_entries, options, {
        signal: controller.signal,
        on_progress,
      })
      controller.abort()
      await expect(cancelled).rejects.toMatchObject({ name: `AbortError` })
      expect(on_progress).not.toHaveBeenCalled()
      const result = await compute_ternary_phase_diagram_async(toy_entries, options, {
        on_progress,
      })
      expect(result).toStrictEqual(compute_ternary_phase_diagram(toy_entries, options))
      expect(on_progress.mock.calls.map(([update]) => update)).toStrictEqual([
        { done: 1, total: 3 },
        { done: 2, total: 3 },
        { done: 3, total: 3 },
      ])
    }
    const frozen = compute_ternary_phase_diagram(
      toy_entries.map(
        ({ temperatures: _unused_param, free_energies: _unused_group, ...rest }) => rest,
      ),
      { elements: toy_elements },
    )
    expect(frozen).toMatchObject({ sources: [`static`], events: [], t_range: [300, 1500] })
  })
})

// Materials Project Li-Co-O (457 entries with structures) under the SISSO model: the classic
// high-temperature reductions must fall out of the sweep
describe(`Li-Co-O with the SISSO model`, () => {
  // Loaded in beforeAll so collecting this file stays cheap when its tests are filtered out
  let entries: PhaseData[] = []
  let diagram: TernaryPhaseDiagram
  beforeAll(() => {
    entries = load_json<PhaseData[]>(
      `${import.meta.dirname}/../../../../src/site/convex-hull/quaternaries/Li-Co-Ni-O.json.gz`,
    ).filter((entry) =>
      Object.entries(entry.composition).every(
        ([element, amt]) => amt <= 0 || [`Li`, `Co`, `O`].includes(element),
      ),
    )
    diagram = compute_ternary_phase_diagram(entries, { n_samples: 35 })
  })
  const vanish_of = (label: string) =>
    diagram.events.find((event) =>
      event.vanished.some((idx) => diagram.phases[idx].label === label),
    )
  const reaction_of = (label: string) => {
    const reaction = vanish_of(label)?.reactions.find(
      (rxn) => rxn.phase !== undefined && diagram.phases[rxn.phase].label === label,
    )
    return reaction && format_reaction(diagram, reaction)
  }

  test(`oxides reduce on heating; Li2O and CoO survive to 2000 K`, () => {
    expect(entries.length).toBeGreaterThan(400)
    expect([diagram.elements, diagram.sources]).toStrictEqual([[`Li`, `Co`, `O`], [`sisso`]])
    // Li2O2 (reduced formula LiO) → Li2O + O2 near 420 K, Co3O4 → CoO near 1430 K
    expect(vanish_of(`LiO`)?.temperature).toBeGreaterThan(350)
    expect(vanish_of(`LiO`)?.temperature).toBeLessThan(600)
    expect(reaction_of(`LiO`)).toBe(`2 LiO → O + Li2O`)
    expect(vanish_of(`Co3O4`)?.temperature).toBeGreaterThan(1200)
    expect(vanish_of(`Co3O4`)?.temperature).toBeLessThan(1700)
    expect(reaction_of(`Co3O4`)).toMatch(/^Co3O4 → .*CoO/)
    const final = labels(diagram, diagram.sections.at(-1)?.stable ?? [])
    expect(final).toStrictEqual(expect.arrayContaining([`Li2O`, `CoO`, `Li`, `Co`, `O`]))
    expect(final).not.toContain(`Co3O4`)
    const polymorph = diagram.events.find((event) => event.kind === `polymorph`)
    expect(
      polymorph?.reactions[0] && format_reaction(diagram, polymorph.reactions[0]),
    ).toMatch(/^(?<f>\w+) \(mp-[\w+-]+\) → \k<f> \(mp-[\w+-]+\)$/)
    expect_events_consistent(diagram)
    expect_evaluator_matches(entries, diagram, [300, 417, 666, 1000, 1430, 1432, 1777, 2000])
  })

  test(`static mode reproduces the Materials Project stable set at every T`, () => {
    const frozen = compute_ternary_phase_diagram(entries, {
      n_samples: 3,
      free_energy: { mode: `static` },
    })
    const mp_stable = [
      ...new Set(
        entries
          .filter((entry) => entry.is_stable)
          .map(
            (entry) =>
              frozen.phases.find((phase) => phase.entry.entry_id === entry.entry_id)?.label ??
              ``,
          ),
      ),
    ].toSorted()
    expect(frozen.events).toStrictEqual([])
    for (const section of frozen.sections)
      expect(labels(frozen, section.stable)).toStrictEqual(mp_stable)
  })
})
