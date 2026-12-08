import type { CompositionType } from '#lib'
import { count_atoms_in_composition, get_reduced_formula } from '#lib/composition/reduce.ts'
import {
  extract_formula_elements,
  fractional_composition,
  normalize_formula_unicode,
  parse_composition,
  parse_formula,
  parse_formula_with_oxidation,
  parse_formula_with_wildcards,
  parse_species_composition,
  parse_species_key,
  type SpeciesComposition,
} from '#lib/composition/parse.ts'
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vite-plus/test'

// formulas the Python package's parse_formula must parse identically (null where TS
// throws), checked in extensions/python/tests/test_formula.py
const shared_vectors: Record<string, CompositionType | null> = JSON.parse(
  readFileSync(`extensions/python/tests/files/formula_vectors.json`, `utf8`),
)

describe(`parse_formula`, () => {
  test.each(Object.entries(shared_vectors))(
    `%s matches the shared vectors`,
    (formula, expected) => {
      if (expected === null)
        expect(() => parse_formula(formula)).toThrow(/ in formula "|No .*elements/)
      else expect(Object.entries(parse_formula(formula))).toEqual(Object.entries(expected))
    },
  )

  test.each([
    [`H2O`, { H: 2, O: 1 }],
    [`NaCl`, { Na: 1, Cl: 1 }],
    [`C60`, { C: 60 }],
    [`C8H10N4O2`, { C: 8, H: 10, N: 4, O: 2 }],
    [`CH3CH2OH`, { C: 2, H: 6, O: 1 }], // repeated elements accumulate
    [`C1000H2000`, { C: 1000, H: 2000 }],
    // parentheses, brackets and nesting
    [`Ca(OH)2`, { Ca: 1, O: 2, H: 2 }],
    [`Ca(OH)`, { Ca: 1, O: 1, H: 1 }],
    [`Al2(SO4)3`, { Al: 2, S: 3, O: 12 }],
    [`((CH3)3C)2O`, { C: 8, H: 18, O: 1 }],
    [`K4[Fe(CN)6]`, { K: 4, Fe: 1, C: 6, N: 6 }],
    [`(H2O)2.5`, { H: 5, O: 2.5 }],
    [`Ca(OH)0.5`, { Ca: 1, O: 0.5, H: 0.5 }],
    [`(H.0000001)2`, { H: 0.0000002 }],
    [`(H0.1)3`, { H: 0.3 }], // float noise rounded away
    // hydrates and adducts: coefficient scales the whole segment
    [`CuSO4·5H2O`, { Cu: 1, S: 1, O: 9, H: 10 }],
    [`CuSO4⋅5H2O`, { Cu: 1, S: 1, O: 9, H: 10 }],
    [`CuSO4•5H2O`, { Cu: 1, S: 1, O: 9, H: 10 }], // bullet U+2022
    [`CuSO4∙5H2O`, { Cu: 1, S: 1, O: 9, H: 10 }], // bullet operator U+2219
    [`MgSO4*7H2O`, { Mg: 1, S: 1, O: 11, H: 14 }],
    [`Fe(NO3)3·9H2O`, { Fe: 1, N: 3, O: 18, H: 18 }],
    [`CaCl2·H2O`, { Ca: 1, Cl: 2, H: 2, O: 1 }],
    [`CaSO4·0.5H2O`, { Ca: 1, S: 1, O: 4.5, H: 1 }],
    [`CuSO4·.5H2O`, { Cu: 1, S: 1, O: 4.5, H: 1 }],
    [`2H2O`, { H: 4, O: 2 }], // leading coefficient on the first segment too
    [`Fe2O3··H2O`, { Fe: 2, O: 4, H: 2 }], // stray separators are harmless
    // fractional / partial occupancies
    [`Li0.5Na0.5Cl`, { Li: 0.5, Na: 0.5, Cl: 1 }],
    [`Li.5Na.5Cl`, { Li: 0.5, Na: 0.5, Cl: 1 }],
    [`Fe2.5O3.75`, { Fe: 2.5, O: 3.75 }],
    // pymatgen's own output for amounts below 1e-4 (Composition.formula: "Fe1e-05 O1")
    [`Fe1e-05 O1`, { Fe: 0.00001, O: 1 }],
    [`Li2.5e-3(Fe1e2)2Er3`, { Li: 0.0025, Fe: 200, Er: 3 }], // E of Er is not an exponent
    [`Fe1e+2O·1e1H2O`, { Fe: 100, O: 11, H: 20 }],
    // charges are accepted and ignored for plain compositions
    [`Fe^2+O3`, { Fe: 1, O: 3 }],
    [`Fe[3+]2O[2-]3`, { Fe: 2, O: 3 }],
    [`Fe2^3+O3^2-`, { Fe: 2, O: 3 }],
    // unicode typography and whitespace
    [`H₂O`, { H: 2, O: 1 }],
    [`Fe₂O₃`, { Fe: 2, O: 3 }],
    [`Ca(OH)₂`, { Ca: 1, O: 2, H: 2 }],
    [`Fe³⁺₂O²⁻₃`, { Fe: 2, O: 3 }],
    [` H2 O `, { H: 2, O: 1 }],
    [`Ca (OH) 2`, { Ca: 1, O: 2, H: 2 }],
    [`H2O\n`, { H: 2, O: 1 }],
    [``, {}],
    // deuterium and tritium count as hydrogen, as in pymatgen's Composition
    [`D2O`, { H: 2, O: 1 }],
    [`T2O`, { H: 2, O: 1 }],
    [`HDO`, { H: 2, O: 1 }],
    [`CD4`, { C: 1, H: 4 }],
    [`DyD2`, { Dy: 1, H: 2 }],
    [`TiTa`, { Ti: 1, Ta: 1 }],
  ])(`%s -> %j`, (formula, expected) => {
    expect(parse_formula(formula)).toEqual(expected)
  })

  test.each([
    [`Xx2`, `Invalid element symbol: Xx`],
    [`FeXxO`, `Invalid element symbol: Xx`],
    [`ABC`, `Invalid element symbol: A`],
    [`h2o`, `Unexpected character "h" at position 0`],
    [`Fe2+`, `Unexpected character "+" at position 3`], // charge needs ^ or []
    [`Fe3+2O2-3`, `Unexpected character "+"`],
    [`Ca(OH2`, `Unbalanced parentheses: missing ")"`],
    [`Fe2O3)`, `Unbalanced parentheses: unexpected ")"`],
    [`)(`, `Unbalanced parentheses`],
    [`(Fe2O3]`, `Unbalanced parentheses: unexpected "]"`],
    [`Mg()O2`, `Empty parentheses`],
    [`CuSO4·5`, `Empty formula segment`],
    [`CuSO4*5`, `Empty formula segment`],
    [`5`, `Empty formula segment`],
    [`Fe^+2-`, `Unexpected character`],
    [`Fe^-2+`, `Unexpected character`],
    [`Fe[+2-]`, `Unexpected character`],
    [`Fe[-2+]`, `Unexpected character`],
    [`Fe1e`, `Unexpected character "e" at position 3`], // exponent needs digits
    [`Fe1E5`, `Invalid element symbol: E`], // uppercase E is an element, never an exponent
  ])(`%s -> %s`, (formula, expected) => {
    expect(() => parse_formula(formula)).toThrow(expected)
  })
})

describe(`normalize_formula_unicode`, () => {
  test.each([
    [`H₂O`, `H2O`],
    [`Fe³⁺`, `Fe^3+`],
    [`SO₄²⁻`, `SO4^2-`],
    [`CuSO₄ ⋅ 5 H₂O`, `CuSO4·5H2O`],
    [`Li−Fe`, `Li-Fe`],
    [`CuSO4•5H2O`, `CuSO4·5H2O`],
    [`CuSO4∙5H2O`, `CuSO4·5H2O`],
  ])(`%s -> %s`, (input, expected) => {
    expect(normalize_formula_unicode(input)).toBe(expected)
  })
})

describe(`parse_formula_with_oxidation`, () => {
  const token = (element: string, amount: number, oxidation_state?: number) => ({
    element,
    amount,
    oxidation_state,
  })
  test.each([
    [`H2O`, [token(`H`, 2), token(`O`, 1)]],
    [`ZnO2Fe`, [token(`Zn`, 1), token(`O`, 2), token(`Fe`, 1)]], // source order kept
    [`Fe^2+O3`, [token(`Fe`, 1, 2), token(`O`, 3)]],
    [`Fe[2+]O3`, [token(`Fe`, 1, 2), token(`O`, 3)]],
    [`Ca^2+Cl2^-`, [token(`Ca`, 1, 2), token(`Cl`, 2, -1)]],
    [`Fe^3+2O^2-3`, [token(`Fe`, 2, 3), token(`O`, 3, -2)]], // charge before count
    [`Ca(OH)2`, [token(`Ca`, 1), token(`O`, 2), token(`H`, 2)]],
    [`Fe(OH)0.5`, [token(`Fe`, 1), token(`O`, 0.5), token(`H`, 0.5)]],
    [`CuSO4·5H2O`, [token(`Cu`, 1), token(`S`, 1), token(`O`, 9), token(`H`, 10)]],
    // same element + same state merges, mixed valence stays separate
    [`Fe^2+Fe^2+`, [token(`Fe`, 2, 2)]],
    [`Fe^2+Fe^3+2O4`, [token(`Fe`, 1, 2), token(`Fe`, 2, 3), token(`O`, 4)]],
    [`FeFe^3+`, [token(`Fe`, 1), token(`Fe`, 1, 3)]],
  ])(`%s`, (formula, expected) => {
    expect(parse_formula_with_oxidation(formula)).toEqual(expected)
  })

  // bare signs are ±1; sign may precede or follow the digits in either syntax
  test.each([
    [`Na^+`, 1],
    [`Cl^-`, -1],
    [`Na[+]`, 1],
    [`Cl[-]`, -1],
    [`S[-2]`, -2],
    [`Fe^+2O`, 2],
    [`Fe^2+O`, 2],
    [`Fe^-2O`, -2],
    [`Fe^2-O`, -2],
    [`Fe[+2]O`, 2],
    [`Fe[2-]O`, -2],
    [`Fe³⁺`, 3],
  ])(`%s -> oxidation %d`, (formula, expected) => {
    expect(parse_formula_with_oxidation(formula)[0].oxidation_state).toBe(expected)
  })
})

// every formula entry point rejects unknown symbols (see parse_formula above for the rest)
test.each([
  [parse_formula_with_oxidation, `Xx2O3`, `Invalid element symbol: Xx`],
  [parse_formula_with_wildcards, `Xx*2`, `Invalid element symbol: Xx`],
  [parse_formula_with_wildcards, `Li*Yy2`, `Invalid element symbol: Yy`],
  [extract_formula_elements, `ABC`, `Invalid element symbol: A`],
])(`%o throws for "%s"`, (parse_fn, input, error) => {
  expect(() => parse_fn(input)).toThrow(error)
})

describe(`parse_formula_with_wildcards`, () => {
  const wild = (amount: number) => ({ element: null, amount })
  const elem = (element: string, amount: number) => ({ element, amount })
  test.each([
    [`LiFe*2*`, [elem(`Li`, 1), elem(`Fe`, 1), wild(2), wild(1)]],
    [`*2O3`, [wild(2), elem(`O`, 3)]],
    [`**O4`, [wild(1), wild(1), elem(`O`, 4)]],
    [`Li*10O20`, [elem(`Li`, 1), wild(10), elem(`O`, 20)]],
    [` Li Fe * 2 * `, [elem(`Li`, 1), elem(`Fe`, 1), wild(2), wild(1)]],
    [``, []],
    [`*`, [wild(1)]],
    [`*0`, [wild(0)]],
    [`*0.5O.25`, [wild(0.5), elem(`O`, 0.25)]],
    [`(*O2)2`, [wild(2), elem(`O`, 4)]],
    [`(Li*2)3O9`, [elem(`Li`, 3), wild(6), elem(`O`, 9)]],
    [`Ca(*)2`, [elem(`Ca`, 1), wild(2)]],
    [`((*O)2)3`, [wild(6), elem(`O`, 6)]],
    [`(OH)0.5*`, [elem(`O`, 0.5), elem(`H`, 0.5), wild(1)]],
    [`Fe2O3`, [elem(`Fe`, 2), elem(`O`, 3)]],
  ])(`"%s" -> %j`, (input, expected) => {
    expect(parse_formula_with_wildcards(input)).toEqual(expected)
  })
})

describe(`extract_formula_elements`, () => {
  test.each([
    [`NbZr2Nb`, {}, [`Nb`, `Zr`]],
    [`Ca(OH)2`, {}, [`Ca`, `H`, `O`]],
    [`ZrNb`, { sorted: false }, [`Zr`, `Nb`]],
    [`Li0Fe2O3`, {}, [`Fe`, `O`]],
    [`(LiFe)0O2`, {}, [`O`]],
    [`H0`, {}, []],
    [``, {}, []],
  ])(`extract_formula_elements(%s, %j) -> %j`, (formula, opts, expected) => {
    expect(extract_formula_elements(formula, opts)).toEqual(expected)
  })
})

describe(`parse_composition`, () => {
  test.each([
    [`Fe2O3`, { Fe: 2, O: 3 }],
    [`Li0Fe2O3`, { Fe: 2, O: 3 }],
    [`(LiFe)0O2`, { O: 2 }],
    [`H0`, {}],
    [
      `{"Fe":70,"Cr":18,"Ni":8,"Mn":2,"Si":1,"C":1}`,
      { Fe: 70, Cr: 18, Ni: 8, Mn: 2, Si: 1, C: 1 },
    ],
    [`{Cu: 88, Sn: 12}`, { Cu: 88, Sn: 12 }], // relaxed JSON with bare keys
    [`{26: 2, 8: 3}`, { Fe: 2, O: 3 }], // bare atomic-number keys, as objects accept
    [` { "Li": 1, "P": 1, "O": 4 } `, { Li: 1, P: 1, O: 4 }],
    [``, {}],
    [
      { H: 2, O: 1 },
      { H: 2, O: 1 },
    ],
    [
      { Fe: 2, O: 3, N: 0 },
      { Fe: 2, O: 3 },
    ], // zero dropped
    [{ Fe: -1, O: 3 }, { O: 3 }], // negative dropped
    [
      { 26: 2, 8: 3 },
      { Fe: 2, O: 3 },
    ], // atomic numbers
    [
      { 1: 2, O: 1 },
      { H: 2, O: 1 },
    ], // mixed keys
    [{}, {}],
  ] as [string | Record<string, number>, CompositionType][])(`%j -> %j`, (input, expected) => {
    expect(parse_composition(input)).toEqual(expected)
  })

  test.each([
    [`Xx2`, `Invalid element symbol: Xx`],
    [`{"Xx":1}`, `Invalid element symbol or atomic number: Xx`],
    [`{Xx: 70, Yy: 18}`, `Invalid element symbol or atomic number: Xx`],
    [`{"H": "two"}`, `Invalid amount for H: two`],
    [`{"H": 1`, `Invalid composition object`],
    [`[1, 2]`, `Unexpected character "1" at position 1`],
    [{ 999: 1 }, `Invalid element symbol or atomic number: 999`],
    [{ 0: 1 }, `Invalid element symbol or atomic number: 0`],
    [{ H: NaN }, `Invalid amount for H: NaN`],
  ] as [string | Record<string, number>, string][])(`throws for %j`, (input, error) => {
    expect(() => parse_composition(input)).toThrow(error)
  })
})

describe(`parse_species_composition`, () => {
  test.each([
    // charge-free input matches parse_composition
    [`Fe2O3`, { Fe: 2, O: 3 }],
    [
      { Fe: 2, O: 3, N: 0 },
      { Fe: 2, O: 3 },
    ],
    [
      { 26: 2, 8: 3 },
      { O: 3, Fe: 2 },
    ], // integer keys iterate in ascending order
    [`H0`, {}],
    [``, {}],
    // species dicts in every key notation, canonicalized to pymatgen's str(Species)
    [
      { 'Fe2+': 1, 'Fe^2+': 1, 'Fe[2+]': 1, 'Fe²⁺': 1, 'Fe²⁻': 1 },
      { 'Fe2+': 4, 'Fe2-': 1 },
    ],
    [`{"Fe2+": 1, "O2-": 1}`, { 'Fe2+': 1, 'O2-': 1 }],
    [`{Fe3+: 2, O2-: 3, Fe[2+]: 1}`, { 'Fe3+': 2, 'O2-': 3, 'Fe2+': 1 }], // relaxed JSON
    [`{Fe²⁺: 1, O²⁻: 1}`, { 'Fe2+': 1, 'O2-': 1 }],
    [{ ' 26 ': 1 }, { Fe: 1 }],
    // formula strings: digits before a sign are the charge, after it the count
    [`Fe2+O2-`, { 'Fe2+': 1, 'O2-': 1 }],
    [`Fe3+2O2-3`, { 'Fe3+': 2, 'O2-': 3 }],
    [`Na+Cl-`, { 'Na+': 1, 'Cl-': 1 }],
    [`Ca2+F-2`, { 'Ca2+': 1, 'F-': 2 }],
    [`Fe3+ O2- 1.5`, { 'Fe3+': 1, 'O2-': 1.5 }],
    [`Fe2+1 O2-1`, { 'Fe2+': 1, 'O2-': 1 }], // pymatgen Composition.formula
    [`Fe2.5+2O2-5`, { 'Fe2.5+': 2, 'O2-': 5 }],
    [`Fe^2.5+2O^2-5`, { 'Fe2.5+': 2, 'O2-': 5 }],
    [`Fe2+O2−`, { 'Fe2+': 1, 'O2-': 1 }], // Unicode minus
    [`Fe-O`, { 'Fe-': 1, O: 1 }],
    [`Fe2+1e-05O2-`, { 'Fe2+': 0.00001, 'O2-': 1 }],
    [`Fe2+·5H+2O2-`, { 'Fe2+': 1, 'H+': 10, 'O2-': 5 }],
    [`Fe^3+2O^2-3`, { 'Fe3+': 2, 'O2-': 3 }],
    [`Fe³⁺₂O²⁻₃`, { 'Fe3+': 2, 'O2-': 3 }],
    [`LiFe2+P5+O2-4`, { Li: 1, 'Fe2+': 1, 'P5+': 1, 'O2-': 4 }],
    // one element in two oxidation states stays two species, equal ones are summed
    [`Fe2+Fe3+2O2-4`, { 'Fe2+': 1, 'Fe3+': 2, 'O2-': 4 }],
    [`Fe2+O2-Fe2+`, { 'Fe2+': 2, 'O2-': 1 }],
    // a digit before a sign must be an oxidation state the element takes, unless written as
    // a count and caret charge; bare signs, 0+ and decimals have no count reading to clash with
    [`NH4^+`, { N: 1, 'H+': 4 }],
    [`Mn7+O2-4`, { 'Mn7+': 1, 'O2-': 4 }],
    [`U+Fe0+`, { 'U+': 1, 'Fe0+': 1 }],
    [`Xe2+F-2`, { 'Xe2+': 1, 'F-': 2 }], // pymatgen lists no states for noble gases
  ] as [string | SpeciesComposition, SpeciesComposition][])(`%j -> %j`, (input, expected) => {
    // canonical keys, in first-appearance order
    expect(Object.entries(parse_species_composition(input))).toEqual(Object.entries(expected))
  })

  test.each([
    { 'Fe2+': 1, 'Fe3+': 2, 'O2-': 4 },
    { 'Na+': 1, 'Cl-': 1 },
    { 'Fe2.5+': 2, 'Fe0+': 1, Fe: 1 },
  ])(`canonical species object %j passes through unchanged`, (composition) => {
    expect(Object.entries(parse_species_composition(composition))).toEqual(
      Object.entries(composition),
    )
  })

  test.each([`Xx2+`, `Fe2`, `Fe2+3`, `Fe++`, `fe2+`, `999`, `Fe+2`])(
    `throws for species key %s`,
    (key) => {
      expect(() => parse_species_composition({ [key]: 1 })).toThrow(
        `Invalid species, element symbol or atomic number: ${key}`,
      )
    },
  )

  test.each([
    [{ 'Fe2+': NaN }, `Invalid amount for Fe2+: NaN`],
    [`Xx2+O2-`, `Invalid element symbol: Xx`],
    [`Fe2++O`, `Unexpected character "+"`],
    [`Fe23+O`, `Unexpected character "+" at position 4 in formula "Fe23+O"`],
    [`Fe2+O2-X`, `Invalid element symbol: X at position 8 in formula "Fe2+O2-X"`],
    [`Ir^10+O^2-5`, `Unexpected character "^" at position 2 in formula "Ir^10+O^2-5"`],
    [
      `NH4+`,
      `H has no 4+ oxidation state: write H4^+ for 4 H+ at position 4 in formula "NH4+"`,
    ],
    [
      `SO4-2`,
      `O has no 4- oxidation state: write O4^- for 4 O- at position 4 in formula "SO4-2"`,
    ],
    [`{"Fe2+": "one"}`, `Invalid amount for Fe2+: one`],
  ] as [string | SpeciesComposition, string][])(`throws for %j`, (input, error) => {
    expect(() => parse_species_composition(input)).toThrow(error)
  })

  test.each([
    [`Fe`, { element: `Fe` }],
    [`26`, { element: `Fe` }],
    [`O2-`, { element: `O`, oxidation_state: -2 }],
    [`Cl-`, { element: `Cl`, oxidation_state: -1 }],
    [`Mn7+`, { element: `Mn`, oxidation_state: 7 }],
    [`Fe2.5+`, { element: `Fe`, oxidation_state: 2.5 }],
    [`S[2-]`, { element: `S`, oxidation_state: -2 }],
  ])(`parse_species_key(%s) -> %j`, (key, expected) => {
    expect(parse_species_key(key)).toEqual(expected)
  })
})

describe(`fractional_composition`, () => {
  test.each([
    [
      { H: 2, O: 1 },
      { H: 2 / 3, O: 1 / 3 },
    ],
    [{ H: 5 }, { H: 1 }],
    [
      { Li: 0.5, Na: 0.5, Cl: 1 },
      { Li: 0.25, Na: 0.25, Cl: 0.5 },
    ],
    [{ H: 2, O: 0, N: -1 }, { H: 1 }], // non-positive amounts skipped
    [{}, {}],
    [{ H: 0, O: 0 }, {}],
  ])(`atomic fractions of %j`, (input, expected) => {
    const result = fractional_composition(input)
    expect(Object.keys(result)).toEqual(Object.keys(expected))
    for (const [elem, frac] of Object.entries(expected)) {
      expect(result[elem as keyof typeof result]).toBeCloseTo(frac, 12)
    }
  })

  // hand-computed from the standard atomic weights in element data
  // (H 1.008, O 15.999, Fe 55.8452, C 12.011)
  test.each([
    [
      { H: 2, O: 1 },
      { H: 2.016 / 18.015, O: 15.999 / 18.015 },
    ],
    [
      { Fe: 2, O: 3 },
      { Fe: 111.6904 / 159.6874, O: 47.997 / 159.6874 },
    ],
    [{ C: 1 }, { C: 1 }],
    [
      { C: 0.5, H: 2 },
      { C: 6.0055 / 8.0215, H: 2.016 / 8.0215 },
    ],
  ])(`mass fractions of %j`, (input, expected) => {
    const result = fractional_composition(input, true)
    for (const [elem, frac] of Object.entries(expected)) {
      expect(Math.abs((result[elem as keyof typeof result] ?? NaN) - frac)).toBeLessThan(1e-9)
    }
    expect(Object.values(result).reduce((sum, frac) => sum + frac, 0)).toBeCloseTo(1, 12)
  })

  test.each([false, true])(`throws for unknown elements (by_weight=%s)`, (by_weight) => {
    expect(() => fractional_composition({ Xx: 1 } as CompositionType, by_weight)).toThrow(
      `Unknown element: Xx`,
    )
  })
})

describe(`count_atoms_in_composition`, () => {
  test.each([
    [{ H: 2, O: 1 }, 3],
    [{ C: 6, H: 12, O: 6 }, 24],
    [{ H: 2.5, O: 1.5 }, 4],
    [{}, 0],
  ])(`%j -> %d`, (input, expected) => {
    expect(count_atoms_in_composition(input)).toBe(expected)
  })
})

describe(`get_reduced_formula`, () => {
  test.each([
    [
      { Fe: 2, O: 4 },
      { Fe: 1, O: 2 },
    ],
    [
      { H: 4, O: 2 },
      { H: 2, O: 1 },
    ],
    [
      { Fe: 2, O: 3 },
      { Fe: 2, O: 3 },
    ],
    [
      { Fe: 6, O: 9 },
      { Fe: 2, O: 3 },
    ],
    [{ C: 1 }, { C: 1 }],
    [{}, {}],
    [
      { Fe: 2, O: 0, N: 4 },
      { Fe: 1, N: 2 },
    ], // zero amounts dropped
    // fractional amounts scale to the smallest integer formula
    [
      { Li: 0.5, Na: 0.5, Cl: 1 },
      { Li: 1, Na: 1, Cl: 2 },
    ],
    [
      { Fe: 1.5, O: 3 },
      { Fe: 1, O: 2 },
    ],
    [
      { Fe: 0.25, O: 0.5 },
      { Fe: 1, O: 2 },
    ],
    [
      { Li: 1 / 3, Ni: 1 / 3, Mn: 1 / 3, O: 2 },
      { Li: 1, Ni: 1, Mn: 1, O: 6 },
    ],
    [
      { Fe: 0.3333, O: 0.6667 },
      { Fe: 1, O: 2 },
    ], // rounded input: fractions match 1:2 within 1e-4
    [
      { Fe: 0.123456, O: 1 },
      { Fe: 10, O: 81 },
    ], // 10/81 = 0.123457: the 3% snap used to give FeO8
    [
      { Fe: 0.01, O: 0.99 },
      { Fe: 1, O: 99 },
    ], // dilute ratios resolve exactly (the 3% snap gave FeO97)
    [
      { Fe: 0.005, O: 1 },
      { Fe: 1, O: 200 },
    ],
    [
      { Fe: 1.01, O: 2 },
      { Fe: 101, O: 200 },
    ], // 1% off an integer is a real ratio, not rounding noise
    [
      { Fe: 0.00001, O: 1 },
      { Fe: 0.00001, O: 1 },
    ], // finer than 1/MAX_FORMULA_DENOMINATOR: left fractional rather than dropping Fe
    [
      { Fe: 1e300, O: 2 },
      { Fe: 1e300, O: 2 },
    ], // beyond safe integer range
  ])(`%j -> %j`, (input, expected) => {
    expect(get_reduced_formula(input)).toEqual(expected)
  })

  test.each([1e-200, 1e-5, 1e-4, 1, 1e4, 1e200])(
    `reduction is independent of scale (%s) and element order`,
    (scale) => {
      for (const [composition, expected] of [
        [
          { Fe: 0.3333, O: 0.6667 },
          { Fe: 1, O: 2 },
        ],
        [
          { Fe: 1, O: 2 },
          { Fe: 1, O: 2 },
        ],
        [
          { Fe: 0.01, O: 0.99 },
          { Fe: 1, O: 99 },
        ],
        [
          { Fe: 2, O: 19998 },
          { Fe: 1, O: 9999 },
        ],
        [
          { Li: 1 / 3, Ni: 1 / 3, Mn: 1 / 3, O: 2 },
          { Li: 1, Ni: 1, Mn: 1, O: 6 },
        ],
      ]) {
        const entries = Object.entries(composition).map(([symbol, amount]) => [
          symbol,
          amount * scale,
        ])
        expect(get_reduced_formula(Object.fromEntries(entries))).toEqual(expected)
        const reversed = Object.fromEntries(entries.toReversed())
        expect(get_reduced_formula(reversed)).toEqual(expected)
      }
      const dilute = { Fe: 0.00001 * scale, O: scale }
      expect(get_reduced_formula(dilute)).toEqual(dilute)
    },
  )
})
