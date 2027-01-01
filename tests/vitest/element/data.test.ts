// Element data structure plus physicality checks that properties follow periodic trends
import { type ElementSymbol, element_data } from '#lib/element/index.ts'
import { element_by_symbol } from '#lib/element/data.ts'
import { element_core, element_for_mass } from '#lib/element/core.ts'
import { get_electro_neg_formula } from '#lib/composition/format.ts'
import { element_from_lammps_type, parse_subshells } from '#lib/element/helpers.ts'
import { expect, test } from 'vite-plus/test'
import { CATEGORY_COUNTS as expected_counts } from '../test-fixtures.ts'

const get_element = (symbol: ElementSymbol) => {
  const element = element_by_symbol.get(symbol)
  if (!element) throw new Error(`Element ${symbol} not found`)
  return element
}

// Known atomic mass anomalies (element with lower Z has higher mass)
const ATOMIC_MASS_INVERSIONS = [
  [`Ar`, `K`],
  [`Co`, `Ni`],
  [`Te`, `I`],
  [`Th`, `Pa`],
  [`U`, `Np`],
  [`Pu`, `Am`],
  [`Bh`, `Hs`],
] as const
const EQUAL_MASS_PAIRS = [
  [`Cm`, `Bk`],
  [`Fl`, `Mc`],
  [`Ts`, `Og`],
] as const

// IUPAC standard atomic weights without the uncertainty digit, which was fused onto them
// (207.2(1) stored as 207.21), skewing ASE velocities and densities
test.each([
  [`Pb`, 207.2],
  [`Fe`, 55.845],
  [`Na`, 22.98976928],
  [`Cu`, 63.546],
  [`Zn`, 65.38],
  // 173.045(10), not ASE's pre-2015 173.054
  [`Yb`, 173.045],
] as const)(`%s atomic mass is %d`, (symbol, mass) => {
  expect(element_core.get(symbol)?.atomic_mass).toBe(mass)
  expect(get_element(symbol).atomic_mass).toBe(mass)
})

test(`element data basics`, () => {
  expect(element_data).toHaveLength(118)
  expect(element_data[0].name).toBe(`Hydrogen`)
  expect(element_data[0].category).toBe(`diatomic nonmetal`)
  expect(element_data[0].atomic_mass).toBe(1.008)
  expect(element_data[0].electronegativity).toBe(2.2)
  expect(element_data[0].electron_configuration).toBe(`1s1`)
  expect(element_data[111].name).toBe(`Copernicium`)
  expect(element_data[111].summary).not.toMatch(/copernicum/i)
  expect(element_by_symbol.size).toBe(element_data.length)
  for (const [idx, element] of element_data.entries()) {
    const { symbol, period, column } = element
    expect(element_by_symbol.get(symbol)).toBe(element)
    expect(symbol, `element ${idx}`).toMatch(/^[A-Z][a-z]?$/)
    expect(element.name, symbol).not.toBe(``)
    expect(element.number, symbol).toBe(idx + 1)
    expect(typeof element.density, symbol).toBe(`number`)
    expect(period, symbol).toBeGreaterThanOrEqual(1)
    expect(period, symbol).toBeLessThanOrEqual(7)
    expect(column, symbol).toBeGreaterThanOrEqual(1)
    expect(column, symbol).toBeLessThanOrEqual(18)
    // Pd ([Kr] 4d10) fills 4 shells, though it sits in period 5
    expect(
      element.shells.reduce((sum, count) => sum + count, 0),
      symbol,
    ).toBe(element.number)
    expect(element.n_shells, symbol).toBe(element.shells.length)
    // a footnote digit fused onto a count (Np 15 as 153) exceeds any real one
    expect(element.number_of_isotopes ?? 0, symbol).toBeLessThan(50)
    // one NIST list in eV: rising stage by stage, and no neutral atom above He's 24.59 eV
    const { first_ionization, ionization_energies } = element
    expect(first_ionization, symbol).toBe(ionization_energies[0] ?? null)
    expect(first_ionization ?? 0, symbol).toBeLessThan(24.6)
    for (const [stage, energy] of ionization_energies.slice(1).entries())
      expect(energy, `${symbol} stage ${stage + 2}`).toBeGreaterThan(
        ionization_energies[stage],
      )
  }
  // NIST ASD values that older tables (Ta 7.89 eV, Mo IV 46.4 eV) got wrong
  expect(get_element(`Ta`).first_ionization).toBe(7.549571)
  expect(get_element(`Mo`).ionization_energies[3]).toBe(40.33)
  expect(get_element(`Lr`).first_ionization).toBe(4.96)
  // noble gases with a Pauling value
  const noble = [`Kr`, `Xe`, `Rn`] as const
  expect(noble.map((symbol) => get_element(symbol).electronegativity)).toStrictEqual([
    3, 2.6, 2.2,
  ])
})

test(`category counts`, () => {
  const counts: Record<string, number> = {}
  for (const { category } of element_data) {
    counts[category] = (counts[category] ?? 0) + 1
  }
  expect(counts).toStrictEqual(expected_counts)
})

type TrendProp = `atomic_radius` | `covalent_radius` | `electronegativity` | `first_ionization`
const chain = (symbols: ElementSymbol[]): [ElementSymbol, ElementSymbol][] =>
  symbols.slice(1).map((next, idx) => [symbols[idx], next])
const above_h = (symbols: ElementSymbol[]): [ElementSymbol, ElementSymbol][] =>
  symbols.map((symbol) => [symbol, `H`])
const pairs = (
  prop: TrendProp,
  list: [ElementSymbol, ElementSymbol][],
  strict = true,
): [TrendProp, ElementSymbol, `>` | `>=`, ElementSymbol][] =>
  list.map(([larger, smaller]) => [prop, larger, strict ? `>` : `>=`, smaller])

// Each pair asserts the first element's value exceeds the second's
const TREND_PAIRS = [
  // Every common element is larger than H (catches H having a larger radius than O)
  ...pairs(
    `atomic_radius`,
    above_h([`O`, `N`, `C`, `B`, `Be`, `Li`, `S`, `P`, `Si`, `Cl`, `F`]),
  ),
  // down-group trends for halogens, chalcogens, alkali, alkaline earth, pnictogens
  ...pairs(`atomic_radius`, chain([`I`, `Br`, `Cl`, `F`])),
  ...pairs(`atomic_radius`, chain([`Te`, `Se`, `S`, `O`])),
  ...pairs(`atomic_radius`, chain([`Cs`, `Rb`, `K`, `Na`, `Li`])),
  ...pairs(`atomic_radius`, chain([`Ba`, `Sr`, `Ca`, `Mg`, `Be`])),
  ...pairs(`atomic_radius`, chain([`Bi`, `Sb`, `As`, `P`, `N`])),
  // across periods 2 and 3 (Si/P/S/Cl tie in this dataset)
  ...pairs(`atomic_radius`, chain([`Li`, `Be`, `B`, `C`, `N`, `O`, `F`])),
  ...pairs(`atomic_radius`, chain([`Na`, `Mg`, `Al`, `Si`])),
  ...pairs(`atomic_radius`, chain([`Si`, `P`, `S`, `Cl`]), false),
  ...pairs(`covalent_radius`, above_h([`O`, `N`, `C`])),
  ...pairs(`covalent_radius`, chain([`I`, `Br`, `Cl`, `F`])),
  ...pairs(`covalent_radius`, chain([`Te`, `Se`, `S`, `O`])),
  ...pairs(`covalent_radius`, chain([`Cs`, `Rb`, `K`, `Na`, `Li`])),
  ...pairs(`electronegativity`, chain([`F`, `O`, `Cl`, `N`, `Br`, `S`, `C`, `H`])),
  // K == Rb in this dataset, so Rb is skipped
  ...pairs(`electronegativity`, chain([`Li`, `Na`, `K`, `Cs`]), false),
  ...pairs(`first_ionization`, chain([`He`, `Ne`, `Ar`, `Kr`, `Xe`])),
  ...pairs(`first_ionization`, chain([`Li`, `Na`, `K`, `Rb`, `Cs`])),
  // noble gases > adjacent alkali metals
  ...pairs(`first_ionization`, [
    [`He`, `Li`],
    [`Ne`, `Na`],
    [`Ar`, `K`],
    [`Kr`, `Rb`],
    [`Xe`, `Cs`],
  ]),
]

test.each(TREND_PAIRS)(`%s: %s %s %s`, (prop, larger, op, smaller) => {
  const [larger_val, smaller_val] = [get_element(larger)[prop], get_element(smaller)[prop]]
  if (larger_val === null || smaller_val === null)
    throw new Error(`${prop} missing for ${larger} or ${smaller}`)
  if (op === `>`) expect(larger_val).toBeGreaterThan(smaller_val)
  else expect(larger_val).toBeGreaterThanOrEqual(smaller_val)
})

test.each([
  [`atomic_radius`, 0.1, 3.0],
  [`covalent_radius`, 0.1, 2.6],
  [`electronegativity`, 0.7, 4.0],
  [`first_ionization`, 3, 25],
] as const)(`all non-null %s values lie in [%s, %s]`, (prop, min, max) => {
  for (const element of element_data) {
    const value = element[prop]
    if (value === null) continue
    expect(value, element.symbol).toBeGreaterThanOrEqual(min)
    expect(value, element.symbol).toBeLessThanOrEqual(max)
  }
})

// Wikipedia's element data pages, which pymatgen matches except Pm melting and Pr boiling.
// The old values (Nd affinity 184.87 kJ/mol above O's 141, Pm melting at Pr's 1204 K, Er
// boiling at Tb's 3503 K) put wrong colors on periodic-table heatmaps.
test.each([
  [`electron_affinity`, { Ga: 29.06, Ce: 57.91, Pr: 10.54, Nd: 9.406, Gd: 20.5, Tb: 12.67 }],
  [`electron_affinity`, { Dy: 1.45, Lu: 23.04, Tl: 30.88, Th: 58.63, U: 30.39, Og: 7.72 }],
  [`electron_affinity`, { O: 140.976, Cl: 348.575 }],
  [`melting_point`, { B: 2349, O: 54.36, Cr: 2180, Ru: 2607, Pm: 1315, Am: 1449, Cm: 1613 }],
  [`boiling_point`, { Tc: 4538, Pr: 3403, Er: 3141, Si: 3538, Cu: 2835 }],
] as const)(`%s matches reference values %j`, (prop, expected) => {
  for (const [symbol, value] of Object.entries(expected)) {
    const actual = Number(get_element(symbol as ElementSymbol)[prop])
    // 0.1%: reference values carry 3-6 significant digits
    expect(Math.abs(actual - value) / value, symbol).toBeLessThan(1e-3)
  }
})

// Pauling χ of thallium is valence dependent: 1.62 for Tl(I), its common state, and 2.04 for
// Tl(III) (Allred, J. Inorg. Nucl. Chem. 17, 215 (1961)). The Tl(III) value put Tl after Ga,
// In and Bi, so electronegativity-ordered formulas read InTlSe2 for TlInSe2.
test.each([
  [`TlInSe2`, `TlInSe2`],
  [`TlBiSe2`, `TlBiSe2`],
  [`GaTlSe2`, `TlGaSe2`],
  [`TlCuCl3`, `TlCuCl3`],
])(`Tl(I) electronegativity orders %s as %s`, (input, expected) => {
  expect(get_element(`Tl`).electronegativity).toBe(1.62)
  expect(get_electro_neg_formula(input, { plain_text: true, delim: `` })).toBe(expected)
})

test(`fluorine has highest electronegativity`, () => {
  const max = Math.max(
    ...element_data.map(({ electronegativity }) => electronegativity ?? -Infinity),
  )
  expect(get_element(`F`).electronegativity).toBe(max)
})

test(`atomic_mass anomalies match known set (detects data changes)`, () => {
  const known_anomalies = [...ATOMIC_MASS_INVERSIONS, ...EQUAL_MASS_PAIRS].map(
    ([elem_a, elem_b]) => `${elem_a}-${elem_b}`,
  )
  const found_anomalies = element_data
    .slice(1)
    .map((next, idx) => [element_data[idx], next] as const)
    .filter(([prev, next]) => next.atomic_mass <= prev.atomic_mass)
    .map(([prev, next]) => `${prev.symbol}-${next.symbol}`)
  expect(found_anomalies.toSorted()).toStrictEqual(known_anomalies.toSorted())
})

test(`main elements (Z <= 86) have required properties`, () => {
  for (const element of element_data.filter((entry) => entry.number <= 86)) {
    // All main elements need first_ionization
    expect(element.first_ionization, `${element.symbol} first_ionization`).not.toBeNull()

    // Noble gases lack electronegativity; only Ar has a reported atomic radius.
    if (element.category !== `noble gas`) {
      expect(element.electronegativity, `${element.symbol} electronegativity`).not.toBeNull()
    }
    if (element.category === `noble gas` && element.symbol !== `Ar`) continue
    if (element.symbol === `At` || element.symbol === `Fr`) continue
    expect(element.atomic_radius, `${element.symbol} atomic_radius`).not.toBeNull()
  }
})

// Arsenic sublimes at 887 K at 1 atm; its 1090 K melting point needs 28 atm (triple point)
test(`melting point is below boiling point wherever both are known (except subliming As)`, () => {
  const inverted = element_data
    .filter(({ melting_point: melt, boiling_point: boil }) => melt != null && boil != null)
    .filter(({ melting_point: melt, boiling_point: boil }) => Number(melt) >= Number(boil))
    .map(({ symbol }) => symbol)
  expect(inverted).toStrictEqual([`As`])
})

// neutrons describe the most common isotope, within 2.4 u (Te-130) of the average mass: Mt
// listed 278 u with 159 neutrons (Z + N = 268), Cf melted 750 K above its boiling point
test.each(element_data.map((element) => [element.symbol, element] as const))(
  `%s: protons, electrons, subshells and neutrons match Z and atomic mass`,
  (_symbol, { number, protons, electrons, neutrons, atomic_mass, electron_configuration }) => {
    const subshells = parse_subshells(electron_configuration)
    expect(subshells.reduce((sum, subshell) => sum + subshell.electrons, 0)).toBe(number)
    expect(protons).toBe(number)
    expect(electrons).toBe(number)
    expect(Math.abs(number + neutrons - atomic_mass)).toBeLessThan(2.5)
  },
)

test.each([
  [`La`, `[Xe] 5d1 6s2`, `5d1`, [2, 8, 18, 18, 9, 2]],
  [`Ds`, `*[Rn] 5f14 6d8 7s2`, `6d8`, [2, 8, 18, 32, 32, 16, 2]],
  [`Rg`, `*[Rn] 5f14 6d9 7s2`, `6d9`, [2, 8, 18, 32, 32, 17, 2]],
])(`%s electron configurations agree`, (symbol, semantic, full_end, shells) => {
  const element = get_element(symbol as ElementSymbol)
  expect(element.electron_configuration_semantic).toBe(semantic)
  expect(element.electron_configuration.endsWith(full_end)).toBe(true)
  expect(element.shells).toStrictEqual(shells)
})

test(`semantic electron configurations separate every subshell with a space`, () => {
  const unspaced = element_data
    .filter(({ electron_configuration_semantic: config }) =>
      /\d[spdf]\d+(?=[1-7][spdf])/.test(config),
    )
    .map(({ symbol }) => symbol)
  expect(unspaced).toStrictEqual([])
})

// Equal weights (Cm/Bk 247, Fl/Mc 289, Ts/Og 294) go to the lower Z; beads and junk are null.
// 2.014 and 3.016 are deuterium and tritium
test.each([
  [1.008, `H`],
  [2.014, `H`],
  [2.0141, `H`],
  [3.016, `H`],
  [2.5, null],
  [55.845, `Fe`],
  [39.95, `Ar`],
  [39.098, `K`],
  [247, `Cm`],
  [289, `Fl`],
  [294, `Ts`],
  [0.4, null],
  [500, null],
  [Number.NaN, null],
  [Infinity, null],
])(`element_for_mass(%d) -> %s`, (mass, expected) => {
  expect(element_for_mass(mass)).toBe(expected)
})

// compute code reads these small tables instead of bundling the full one
// element_core is the build's `?keys=` pick of data.json.gz: keys an element lacks stay absent
test(`element_core picks the full table's values, in its order`, () => {
  const keys = new Set(
    `symbol number name category atomic_mass atomic_radius covalent_radius metallic_radius
    electronegativity oxidation_states metal metalloid nonmetal neutrons
    electron_configuration`.split(/\s+/),
  )
  expect([...element_core.values()]).toStrictEqual(
    element_data.map((element) =>
      Object.fromEntries(Object.entries(element).filter(([key]) => keys.has(key))),
    ),
  )
})

test(`element_for_mass matches the nearest weight of a full scan on a dense mass grid`, () => {
  const nearest = (mass: number): ElementSymbol | null => {
    let best: { symbol: ElementSymbol; diff: number } | null = null
    for (const { symbol, atomic_mass } of element_data) {
      const diff = Math.abs(atomic_mass - mass)
      if (!best || diff < best.diff) best = { symbol, diff }
    }
    return best && best.diff <= 0.5 ? best.symbol : null
  }
  const weights = element_data.map(({ atomic_mass }) => atomic_mass).toSorted((a, b) => a - b)
  const masses = [
    ...Array.from({ length: 64_000 }, (_unused, idx) => -1 + idx * 0.005),
    ...weights.flatMap((weight) => [-0.5, -1e-9, 0, 1e-9, 0.5].map((delta) => weight + delta)),
    ...weights.slice(1).map((weight, idx) => (weight + weights[idx]) / 2),
  ]
  // masses of deuterium and tritium, which no standard weight is near, are H (table above)
  const is_isotope = (mass: number) =>
    [2.014, 3.016].some((iso) => Math.abs(mass - iso) < 0.05)
  const mismatches = masses.filter(
    (mass) => !is_isotope(mass) && element_for_mass(mass) !== nearest(mass),
  )
  expect(mismatches).toStrictEqual([])
})

// LAMMPS types read as atomic numbers, wrapping past Og and clamping below 1 to H
test.each([
  [1, `H`],
  [14, `Si`],
  [118, `Og`],
  [119, `H`],
  [120, `He`],
  [0, `H`],
  [-3, `H`],
])(`element_from_lammps_type(%d) -> %s`, (atom_type, expected) => {
  expect(element_from_lammps_type(atom_type)).toBe(expected)
})

// These used to be the rounded atomic weight, e.g. 64 for Cu, whose isotopes are 63 and 65
test(`neutrons are those of the most common isotope`, () => {
  const mass_numbers = { H: 1, Fe: 56, Ni: 58, Cu: 63, Br: 79, Ag: 107, Pb: 208, U: 238 }
  const picked = element_data.filter(({ symbol }) => symbol in mass_numbers)
  expect(
    Object.fromEntries(
      picked.map(({ symbol, number, neutrons }) => [symbol, number + neutrons]),
    ),
  ).toStrictEqual(mass_numbers)
})

// Core sizes of PseudoDojo and VASP files, whose semicore variants reach below the last
// noble gas and whose 4f shell may be frozen before 5s
test.each([
  [`O`, 2, `2s2 2p4`],
  [`Ga`, 18, `3d10 4s2 4p1`],
  [`Hf`, 60, `5s2 5p6 5d2 6s2`],
  [`Pb`, 68, `5d10 6s2 6p2`],
  [`Cr`, 10, `3s2 3p6 3d5 4s1`],
  [`Nd`, 49, `4f1 5s2 5p6 6s2`], // Nd_3 freezes three of the 4f electrons
  [`H`, 0, `1s1`],
  [`Dy`, 57, `4f1 5p6 6s2`, [`5p`, `6s`]], // freezes 5s, moves one 4f electron to 5d
  [`Bi`, 66, `5s2 5d10 6s2 6p3`, [`5s`, `5d`, `6s`, `6p`]], // 5p frozen above 5s
] as const)(
  `%s with %i core electrons leaves %s`,
  (symbol, n_core, valence, explicit?: readonly string[]) => {
    const { electron_configuration = ``, number } = element_by_symbol.get(symbol) ?? {}
    const subshells = parse_subshells(electron_configuration, n_core, explicit)
    const left = subshells.flatMap(({ name, electrons, core }) =>
      electrons > core ? [`${name}${electrons - core}`] : [],
    )
    expect(left.join(` `)).toBe(valence)
    expect(subshells.reduce((sum, { electrons }) => sum + electrons, 0)).toBe(number)
    expect(subshells.reduce((sum, { core }) => sum + core, 0)).toBe(n_core)
  },
)

test(`parse_subshells rejects the noble-gas shorthand`, () => {
  expect(() => parse_subshells(`[He] 2s2`)).toThrow(`Invalid subshell "[He]"`)
})
