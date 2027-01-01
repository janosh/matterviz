import { BOLTZMANN_EV_PER_K } from '#lib/constants.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import {
  build_free_energy_model,
  default_t_range,
  g_element_experimental,
  get_volume_per_atom,
  sisso_g_delta,
  sisso_reduced_mass,
} from '#lib/phase-diagram/ternary/free-energy.ts'
import { G_ELEMENTS } from '#lib/phase-diagram/ternary/g-els-data.ts'
import {
  compute_element_mu_shift,
  compute_gas_chemical_potential,
  get_default_gas_provider,
  get_effective_pressures,
} from '#lib/convex-hull/gas-thermodynamics.ts'
import { describe, expect, test } from 'vite-plus/test'
import { make_phase } from '../../test-fixtures.ts'

const elements: ElementSymbol[] = [`Li`, `Co`, `O`]
const lithium = make_phase({ Li: 1 }, -1.9, { entry_id: `Li` })
const cobalt = make_phase({ Co: 1 }, -7, { entry_id: `Co` })
const oxygen_2 = make_phase({ O: 2 }, -2.45, { entry_id: `O2` })
const refs = (2 / 3) * -1.9 + (1 / 3) * -2.45 // Li2O reference energy per atom
const temps = [300, 500, 700]
const li2o_tab = make_phase({ Li: 2, O: 1 }, -4.5, {
  temperatures: temps,
  free_energies: [-4.5, -4.6, -4.7],
})
const li2o_vol = make_phase({ Li: 2, O: 1 }, -4.5, {
  volume_per_atom: 8,
  e_form_per_atom: -2.1,
})
// Li2O atomic fractions, as SISSO's reduced-mass input
const li2o_fractions: [ElementSymbol, number][] = [
  [`Li`, 2 / 3],
  [`O`, 1 / 3],
]
const phase_energy = (
  entries: Parameters<typeof build_free_energy_model>[0],
  options = {},
  idx = 3,
) => build_free_energy_model(entries, elements, options).phases[idx]

test.each([
  [{ volume_per_atom: 12 }, 12],
  [{ structure: { lattice: { volume: 60 }, sites: [{}, {}, {}, {}] } }, 15],
  [{ data: { volume: 40 } }, 20],
  [{ structure: { lattice: { volume: 60 } } }, null],
  [{}, null],
])(`get_volume_per_atom(%o) = %s`, (extra, expected) => {
  expect(get_volume_per_atom({ composition: { Li: 2 }, energy: 0, ...extra })).toBe(expected)
})

test(`SISSO descriptor: reduced mass, G^delta and the elemental table`, () => {
  expect(sisso_reduced_mass(li2o_fractions)).toBeCloseTo((6.94 * 15.999) / (6.94 + 15.999), 2)
  expect(sisso_reduced_mass([[`Li`, 1]])).toBeNull()
  // Bartel 2018 Eq. 4 evaluated by hand: pins all three fitted coefficients
  expect(sisso_g_delta(10, 12, 1000)).toBeCloseTo(-0.31002, 5)
  const oxygen = G_ELEMENTS.O ?? []
  expect(g_element_experimental(`O`, 300)).toBe(oxygen[0])
  expect(g_element_experimental(`O`, 350)).toBeCloseTo((oxygen[0] + oxygen[1]) / 2, 12)
  expect(g_element_experimental(`O`, 2000)).toBe(oxygen.at(-1))
  for (const [element, t_out] of [
    [`O`, 299],
    [`O`, 2001],
    [`Og`, 500],
  ] as const)
    expect(g_element_experimental(element, t_out)).toBeNaN()
})

describe(`build_free_energy_model`, () => {
  test(`static, tabulated and element references`, () => {
    const static_dg = phase_energy([
      lithium,
      cobalt,
      oxygen_2,
      make_phase({ Li: 2, O: 1 }, -4.5),
    ])
    expect(static_dg.source).toBe(`static`)
    expect(static_dg.dg_form(300)).toBeCloseTo(-4.5 - refs, 10)
    expect(static_dg.dg_form(1500)).toBe(static_dg.dg_form(300))
    const tab = build_free_energy_model([lithium, cobalt, oxygen_2, li2o_tab], elements)
    expect(tab.phases[3]).toMatchObject({ source: `tabulated`, t_range: [300, 700] })
    expect(tab.phases[3].dg_form(400)).toBeCloseTo(-4.55 - refs, 10)
    expect(tab.phases[3].dg_form(800)).toBeNaN()
    expect(tab.phases[0].dg_form(800)).toBe(0) // an element is its own reference
    expect(default_t_range(tab)).toStrictEqual([300, 700])
    // A tabulated element reference bounds the diagram and enters every dG_f
    const li_tab = make_phase({ Li: 1 }, -1.9, {
      temperatures: temps,
      free_energies: [-1.9, -2, -2.1],
    })
    const model = build_free_energy_model(
      [li_tab, cobalt, oxygen_2, make_phase({ Li: 2, O: 1 }, -4.5)],
      elements,
    )
    expect(model.reference_t_range).toStrictEqual([300, 700])
    expect(model.phases[3].dg_form(700) - model.phases[3].dg_form(300)).toBeCloseTo(
      (2 / 3) * 0.2,
      10,
    )
    // Elements without a reference entry become dG_f = 0 synthetic references
    expect(
      Object.keys(build_free_energy_model([li2o_tab], elements).unary_refs).toSorted(),
    ).toStrictEqual([`Co`, `Li`, `O`])
  })

  test.each([
    [`auto`, `tabulated`],
    [`static`, `static`],
    [`tabulated`, `tabulated`],
    [`sisso`, `sisso`],
  ] as const)(`mode %s picks %s for an entry with tables and a volume`, (mode, source) => {
    expect(
      phase_energy([lithium, cobalt, oxygen_2, { ...li2o_tab, volume_per_atom: 8 }], { mode })
        .source,
    ).toBe(source)
  })

  test(`sisso: dH_f + G^delta - sum x_e G_e(T); elements at their polymorph offset`, () => {
    const model = build_free_energy_model(
      [lithium, make_phase({ Li: 1 }, -1.85), cobalt, oxygen_2, li2o_vol],
      elements,
      { mode: `sisso` },
    )
    const mass = sisso_reduced_mass(li2o_fractions) ?? NaN
    const expected =
      -2.1 +
      sisso_g_delta(8, mass, 1000) -
      ((2 / 3) * g_element_experimental(`Li`, 1000) +
        (1 / 3) * g_element_experimental(`O`, 1000))
    expect(model.phases[4]).toMatchObject({ source: `sisso`, t_range: [300, 2000] })
    expect(model.phases[4].dg_form(1000)).toBeCloseTo(expected, 10)
    expect(model.phases[4].dg_form(250)).toBeNaN()
    expect(model.phases[4].dg_form(1800)).toBeGreaterThan(model.phases[4].dg_form(300)) // O2 entropy
    expect(model.phases[0].dg_form(1000)).toBe(0)
    expect(model.phases[1].dg_form(1000)).toBeCloseTo(0.05, 10)
    expect(default_t_range(model)).toStrictEqual([300, 2000])
    // dH_f derived from the unary references when e_form_per_atom is absent
    const sisso_at_900 = (e_form_per_atom?: number) =>
      phase_energy([lithium, cobalt, oxygen_2, { ...li2o_vol, e_form_per_atom }], {
        mode: `sisso`,
      }).dg_form(900)
    expect(sisso_at_900(undefined)).toBeCloseTo(sisso_at_900(-4.5 - refs), 10)
    // ...including a synthetic corner (no Co entry) at 0 eV, which used to throw "No E_form"
    const licoo2_at_900 = (e_form_per_atom?: number) =>
      phase_energy(
        [
          lithium,
          oxygen_2,
          make_phase({ Li: 1, Co: 1, O: 2 }, -5, { volume_per_atom: 9, e_form_per_atom }),
        ],
        { mode: `sisso` },
        2,
      ).dg_form(900)
    expect(licoo2_at_900(undefined)).toBeCloseTo(
      licoo2_at_900(-5 - (-1.9 / 4 + -2.45 / 2)),
      10,
    )
  })

  test(`gas atmosphere shifts the oxygen reference`, () => {
    const li2o = make_phase({ Li: 2, O: 1 }, -4.5)
    const gas_config = { enabled_gases: [`O2` as const] }
    const position = (pressure: number, extra = {}) =>
      phase_energy([lithium, cobalt, oxygen_2, li2o], {
        gas_config,
        gas_pressures: { O2: pressure },
        ...extra,
      })
    // 0 K references: the full mu(T, p) - mu(0 K, 1 bar) raises dG_f, more so at higher T
    const base = phase_energy([lithium, cobalt, oxygen_2, li2o])
    const shift_300 = position(1).dg_form(300) - base.dg_form(300)
    expect(shift_300).toBeGreaterThan(0)
    expect(position(1).dg_form(1000) - base.dg_form(1000)).toBeGreaterThan(shift_300)
    // The shift scales with the oxygen fraction (LiO2 has twice Li2O's x_O) and the
    // per-element memo must follow the temperature, not freeze at the first one asked
    const with_lio2 = [lithium, cobalt, oxygen_2, li2o, make_phase({ Li: 1, O: 2 }, -4)]
    const shift_of = (idx: number) =>
      phase_energy(with_lio2, { gas_config, gas_pressures: { O2: 1 } }, idx).dg_form(300) -
      phase_energy(with_lio2, {}, idx).dg_form(300)
    expect(shift_of(4) / shift_of(3)).toBeCloseTo(2, 10)
    const one_model = position(1)
    const [g_300, g_1000] = [one_model.dg_form(300), one_model.dg_form(1000)]
    expect(g_1000 - g_300).toBeCloseTo(
      position(1).dg_form(1000) - position(1).dg_form(300),
      10,
    )
    expect(one_model.dg_form(300)).toBe(g_300)
    // Elements are their own reference and never shift
    expect(
      build_free_energy_model([lithium, cobalt, oxygen_2, li2o], elements, {
        gas_config,
      }).phases[2].dg_form(1000),
    ).toBe(0)
    // Lower pO2 destabilizes oxides by x_O k_B T ln(p) / 2
    expect(position(1e-10).dg_form(1000) - position(1).dg_form(1000)).toBeCloseTo(
      ((1 / 3) * BOLTZMANN_EV_PER_K * 1000 * Math.log(1e10)) / 2,
      8,
    )
    // SISSO references already hold the 1 bar gas, so only the pressure term remains
    const sisso = (pressure?: number) =>
      phase_energy([lithium, cobalt, oxygen_2, li2o_vol], {
        mode: `sisso`,
        gas_config,
        gas_pressures: pressure === undefined ? undefined : { O2: pressure },
      }).dg_form(1000)
    const plain = phase_energy([lithium, cobalt, oxygen_2, li2o_vol], {
      mode: `sisso`,
    }).dg_form(1000)
    expect(sisso(1)).toBeCloseTo(plain, 10)
    expect(sisso(1e-6) - plain).toBeCloseTo(
      ((1 / 3) * BOLTZMANN_EV_PER_K * 1000 * Math.log(1e6)) / 2,
      8,
    )
    // A tabulated O reference already carries its own entropy: pressure term only, no matter
    // where the compound's G(T) comes from
    const o2_tab = { ...oxygen_2, temperatures: [300, 1000], free_energies: [-2.45, -2.45] }
    const tab_at = (pressure: number) =>
      phase_energy([lithium, cobalt, o2_tab, li2o], {
        gas_config,
        gas_pressures: { O2: pressure },
      }).dg_form(1000)
    expect(tab_at(1)).toBeCloseTo(
      phase_energy([lithium, cobalt, o2_tab, li2o]).dg_form(1000),
      10,
    )
    expect(tab_at(1e-6) - tab_at(1)).toBeCloseTo(
      ((1 / 3) * BOLTZMANN_EV_PER_K * 1000 * Math.log(1e6)) / 2,
      8,
    )
  })

  // A compound gas phase sits at mu(T, p) in the compounds' frame: against 0 K references it is
  // the provider's mu(T, p) (minus x_O Δμ_O when O2 sets the O level); against SISSO's
  // experimental elements it is the true formation free energy, JANAF's ΔfG°(CO2, 1000 K) =
  // -395.886 kJ/mol plus the provider's -0.2482 eV/atom carbonate fit, up to graphite's
  // neglected H(298 K) - H(0 K) of 0.0109 eV per C (0.0036 eV/atom of CO2; measured 0.00366)
  test(`compound gas phases: mu(T, p) in the static and SISSO frames`, () => {
    const ca_c_o: ElementSymbol[] = [`Ca`, `C`, `O`]
    const caco3 = make_phase({ Ca: 1, C: 1, O: 3 }, -7, {
      volume_per_atom: 12,
      e_form_per_atom: -2.5,
    })
    const co2_gas = { composition: { C: 1, O: 2 }, energy: 0, gas: `CO2` as const }
    const entries = [
      make_phase({ Ca: 1 }, -2),
      make_phase({ C: 1 }, -9.2),
      make_phase({ O: 2 }, -4.9),
      caco3,
      co2_gas,
    ]
    const gas_at = (mode: `static` | `sisso`, enabled_gases: (`CO2` | `O2`)[]) =>
      build_free_energy_model(entries, ca_c_o, {
        mode,
        gas_config: { enabled_gases, pressures: { CO2: 1, O2: 0.2 } },
      }).phases[4]
    const provider = get_default_gas_provider()
    const mu_co2 = compute_gas_chemical_potential(provider, `CO2`, 1000, 1)
    expect(gas_at(`static`, [`CO2`])).toMatchObject({ source: `gas`, t_range: null })
    expect(gas_at(`static`, [`CO2`]).dg_form(1000)).toBeCloseTo(mu_co2, 12)
    const pressures = get_effective_pressures({ pressures: { O2: 0.2 } })
    const delta_mu_o = compute_element_mu_shift(
      `O`,
      { enabled_gases: [`O2`] },
      1000,
      pressures,
    )
    expect(gas_at(`static`, [`CO2`, `O2`]).dg_form(1000)).toBeCloseTo(
      mu_co2 - (2 / 3) * delta_mu_o,
      12,
    )
    const sisso = gas_at(`sisso`, [`CO2`])
    expect(sisso.t_range).toStrictEqual([300, 2000])
    const janaf = -395.886 / 96.48533212 / 3 - 0.2482
    expect(Math.abs(sisso.dg_form(1000) - janaf)).toBeLessThan(0.004)
    expect(sisso.dg_form(250)).toBeNaN()
    // without an atmosphere a gas phase has no mu(T, p) to sit at
    expect(() => build_free_energy_model(entries, ca_c_o)).toThrow(/needs gas_config/)
  })

  test(`references: exclude_from_hull entries are skipped, disjoint tables throw`, () => {
    const li_low = make_phase({ Li: 1 }, -9, { exclude_from_hull: true })
    const model = build_free_energy_model(
      [li_low, lithium, cobalt, oxygen_2, make_phase({ Li: 2, O: 1 }, -4.5)],
      elements,
    )
    expect(model.unary_refs.Li).toBe(lithium)
    expect(model.phases[0].dg_form(300)).toBeCloseTo(-9 + 1.9, 10)
    const o2_late = { ...oxygen_2, temperatures: [800, 1200], free_energies: [-2.45, -2.45] }
    const li_early = { ...lithium, temperatures: [300, 700], free_energies: [-1.9, -1.9] }
    expect(() => build_free_energy_model([li_early, cobalt, o2_late], elements)).toThrow(
      /share no temperature range: Li = 300–700 K, O = 800–1200 K/,
    )
  })
})
