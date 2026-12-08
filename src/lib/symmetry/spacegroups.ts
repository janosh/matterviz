// Space group to crystal system mappings and utilities

import { sorted_numbers, type Vec2 } from '#lib/math.ts'
// type-only import (erased at runtime, so no import cycle with #lib/plot)
import type { SunburstNode } from '#lib/plot/core/utils/hierarchy-layout.ts'

// Crystal system ranges: [min, max] space group numbers (inclusive)
export const CRYSTAL_SYSTEM_RANGES: Record<CrystalSystem, Vec2> = {
  triclinic: [1, 2],
  monoclinic: [3, 15],
  orthorhombic: [16, 74],
  tetragonal: [75, 142],
  trigonal: [143, 167],
  hexagonal: [168, 194],
  cubic: [195, 230],
}

// Colors matching pymatviz's spacegroup_bar
export const CRYSTAL_SYSTEM_COLORS: Record<CrystalSystem, string> = {
  triclinic: `red`,
  monoclinic: `teal`,
  orthorhombic: `blue`,
  tetragonal: `green`,
  trigonal: `orange`,
  hexagonal: `purple`,
  cubic: `darkred`,
} as const

// Ordered list of crystal systems (by space group number range)
export const CRYSTAL_SYSTEMS = [
  `triclinic`,
  `monoclinic`,
  `orthorhombic`,
  `tetragonal`,
  `trigonal`,
  `hexagonal`,
  `cubic`,
] as const
export type CrystalSystem = (typeof CRYSTAL_SYSTEMS)[number]

// Crystal system of a space group given as number, Hermann-Mauguin symbol or numeric string
export function spacegroup_to_crystal_sys(spacegroup: number | string): CrystalSystem | null {
  const num = normalize_spacegroup(spacegroup)
  if (num === null) return null
  for (const [system, [min, max]] of Object.entries(CRYSTAL_SYSTEM_RANGES)) {
    if (num >= min && num <= max) return system as CrystalSystem
  }
  return null
}

// Trigonal space groups with rhombohedral (R-centered) Bravais lattices. All other
// trigonal groups have primitive hexagonal lattices.
const RHOMBOHEDRAL_SPACEGROUPS = new Set([146, 148, 155, 160, 161, 166, 167])

// The 7 lattice systems: like crystal systems except the trigonal crystal system splits
// into rhombohedral (R-centered groups) and hexagonal (P groups) lattice systems.
type LatticeSystem = Exclude<CrystalSystem, `trigonal`> | `rhombohedral`

// Lattice system (classification of the Bravais lattice). Differs from the crystal system
// only for trigonal groups: R-centered ones (R3, R-3m, …) have rhombohedral lattices while
// P-trigonal ones (P3, P-3m1, …) have hexagonal lattices.
export function spacegroup_to_lattice_system(
  spacegroup: number | string,
): LatticeSystem | null {
  const crystal_sys = spacegroup_to_crystal_sys(spacegroup)
  if (crystal_sys !== `trigonal`) return crystal_sys
  const num = normalize_spacegroup(spacegroup)
  return num !== null && RHOMBOHEDRAL_SPACEGROUPS.has(num) ? `rhombohedral` : `hexagonal`
}

// Hermann-Mauguin spellings differ only in subscript underscores and spaces: pymatgen's
// `P2_1/c`, compact `P21/c` (ICSD, papers), ASE/CIF `P 21/c`, full ITA `P 1 21/c 1`. Setting
// suffixes (spglib/CIF `R-3m:H`, `R3c:R`, `Fd-3m:2`) name the same group, so they go too.
const strip_setting = (symbol: string): string => symbol.replace(/:\w+\s*$/, ``)
const compact_symbol = (symbol: string): string =>
  strip_setting(symbol).replaceAll(/[\s_]/g, ``)
// What joins each two adjacent digits: `_` a screw axis (`4_2`), a space two axes (`4 2 2`),
// `` either (`P422`, `P42/n`). The table writes every screw axis with `_`, so its `` is two
// axes, and a spelling may only fill in what the table leaves open: without this, Hall
// `P 4 2` (89) compacted to `P42` reads as P4_2 (77).
const digit_joints = (symbol: string): string[] =>
  Array.from(strip_setting(symbol).matchAll(/\d(?<joint>[\s_]*)(?=\d)/g), ({ groups }) => {
    const joint = groups?.joint ?? ``
    return joint.includes(`_`) ? `_` : joint && ` `
  })
const joints_agree = (input: string, symbol: string): boolean => {
  const table_joints = digit_joints(symbol)
  return digit_joints(input).every(
    (joint, idx) => !joint || (joint === `_`) === (table_joints[idx] === `_`),
  )
}

// Normalize space group input (number, Hermann-Mauguin symbol in any of the spellings above,
// or numeric string like "225") to a space group number in [1, 230], or null if invalid
export function normalize_spacegroup(spacegroup: number | string): number | null {
  if (typeof spacegroup === `number`) {
    return Number.isInteger(spacegroup) && spacegroup >= 1 && spacegroup <= 230
      ? spacegroup
      : null
  }
  // a Map, not a plain object: `constructor`, `toString`, `__proto__` and friends would be
  // inherited from Object.prototype and come back as a function where a number is promised
  const symbol = COMPACT_TO_SYMBOL.get(compact_symbol(spacegroup))
  if (symbol !== undefined && joints_agree(spacegroup, symbol)) {
    return SPACEGROUP_SYMBOL_TO_NUM[symbol]
  }
  // numeric strings like `225`, `62.0` (a float column's) or `146:R`, but not `62.5`
  const int_match = /^\s*(?<num>\d+)(?:\.0*)?(?::\w+)?\s*$/.exec(spacegroup)
  return int_match ? normalize_spacegroup(Number(int_match.groups?.num)) : null
}

export const SPACEGROUP_SYMBOL_TO_NUM: Record<string, number> = {
  // Triclinic
  P1: 1,
  'P-1': 2,
  // Monoclinic
  P2: 3,
  P2_1: 4,
  C2: 5,
  Pm: 6,
  Pc: 7,
  Cm: 8,
  Cc: 9,
  'P2/m': 10,
  'P2_1/m': 11,
  'C2/m': 12,
  'P2/c': 13,
  'P2_1/c': 14,
  'C2/c': 15,
  // Orthorhombic
  P222: 16,
  P222_1: 17,
  P2_12_12: 18,
  P2_12_12_1: 19,
  C222_1: 20,
  C222: 21,
  F222: 22,
  I222: 23,
  I2_12_12_1: 24,
  Pmm2: 25,
  Pmc2_1: 26,
  Pcc2: 27,
  Pma2: 28,
  Pca2_1: 29,
  Pnc2: 30,
  Pmn2_1: 31,
  Pba2: 32,
  Pna2_1: 33,
  Pnn2: 34,
  Cmm2: 35,
  Cmc2_1: 36,
  Ccc2: 37,
  Amm2: 38,
  Aem2: 39,
  Ama2: 40,
  Aea2: 41,
  Fmm2: 42,
  Fdd2: 43,
  Imm2: 44,
  Iba2: 45,
  Ima2: 46,
  Pmmm: 47,
  Pnnn: 48,
  Pccm: 49,
  Pban: 50,
  Pmma: 51,
  Pnna: 52,
  Pmna: 53,
  Pcca: 54,
  Pbam: 55,
  Pccn: 56,
  Pbcm: 57,
  Pnnm: 58,
  Pmmn: 59,
  Pbcn: 60,
  Pbca: 61,
  Pnma: 62,
  Cmcm: 63,
  Cmce: 64,
  Cmmm: 65,
  Cccm: 66,
  Cmme: 67,
  Ccce: 68,
  Fmmm: 69,
  Fddd: 70,
  Immm: 71,
  Ibam: 72,
  Ibca: 73,
  Imma: 74,
  // Tetragonal
  P4: 75,
  P4_1: 76,
  P4_2: 77,
  P4_3: 78,
  I4: 79,
  I4_1: 80,
  'P-4': 81,
  'I-4': 82,
  'P4/m': 83,
  'P4_2/m': 84,
  'P4/n': 85,
  'P4_2/n': 86,
  'I4/m': 87,
  'I4_1/a': 88,
  P422: 89,
  P42_12: 90,
  P4_122: 91,
  P4_12_12: 92,
  P4_222: 93,
  P4_22_12: 94,
  P4_322: 95,
  P4_32_12: 96,
  I422: 97,
  I4_122: 98,
  P4mm: 99,
  P4bm: 100,
  P4_2cm: 101,
  P4_2nm: 102,
  P4cc: 103,
  P4nc: 104,
  P4_2mc: 105,
  P4_2bc: 106,
  I4mm: 107,
  I4cm: 108,
  I4_1md: 109,
  I4_1cd: 110,
  'P-42m': 111,
  'P-42c': 112,
  'P-42_1m': 113,
  'P-42_1c': 114,
  'P-4m2': 115,
  'P-4c2': 116,
  'P-4b2': 117,
  'P-4n2': 118,
  'I-4m2': 119,
  'I-4c2': 120,
  'I-42m': 121,
  'I-42d': 122,
  'P4/mmm': 123,
  'P4/mcc': 124,
  'P4/nbm': 125,
  'P4/nnc': 126,
  'P4/mbm': 127,
  'P4/mnc': 128,
  'P4/nmm': 129,
  'P4/ncc': 130,
  'P4_2/mmc': 131,
  'P4_2/mcm': 132,
  'P4_2/nbc': 133,
  'P4_2/nnm': 134,
  'P4_2/mbc': 135,
  'P4_2/mnm': 136,
  'P4_2/nmc': 137,
  'P4_2/ncm': 138,
  'I4/mmm': 139,
  'I4/mcm': 140,
  'I4_1/amd': 141,
  'I4_1/acd': 142,
  // Trigonal
  P3: 143,
  P3_1: 144,
  P3_2: 145,
  R3: 146,
  'P-3': 147,
  'R-3': 148,
  P312: 149,
  P321: 150,
  P3_112: 151,
  P3_121: 152,
  P3_212: 153,
  P3_221: 154,
  R32: 155,
  P3m1: 156,
  P31m: 157,
  P3c1: 158,
  P31c: 159,
  R3m: 160,
  R3c: 161,
  'P-31m': 162,
  'P-31c': 163,
  'P-3m1': 164,
  'P-3c1': 165,
  'R-3m': 166,
  'R-3c': 167,
  // Hexagonal
  P6: 168,
  P6_1: 169,
  P6_5: 170,
  P6_2: 171,
  P6_4: 172,
  P6_3: 173,
  'P-6': 174,
  'P6/m': 175,
  'P6_3/m': 176,
  P622: 177,
  P6_122: 178,
  P6_522: 179,
  P6_222: 180,
  P6_422: 181,
  P6_322: 182,
  P6mm: 183,
  P6cc: 184,
  P6_3cm: 185,
  P6_3mc: 186,
  'P-6m2': 187,
  'P-6c2': 188,
  'P-62m': 189,
  'P-62c': 190,
  'P6/mmm': 191,
  'P6/mcc': 192,
  'P6_3/mcm': 193,
  'P6_3/mmc': 194,
  // Cubic
  P23: 195,
  F23: 196,
  I23: 197,
  P2_13: 198,
  I2_13: 199,
  'Pm-3': 200,
  'Pn-3': 201,
  'Fm-3': 202,
  'Fd-3': 203,
  'Im-3': 204,
  'Pa-3': 205,
  'Ia-3': 206,
  P432: 207,
  P4_232: 208,
  F432: 209,
  F4_132: 210,
  I432: 211,
  P4_332: 212,
  P4_132: 213,
  I4_132: 214,
  'P-43m': 215,
  'F-43m': 216,
  'I-43m': 217,
  'P-43n': 218,
  'F-43c': 219,
  'I-43d': 220,
  'Pm-3m': 221,
  'Pn-3n': 222,
  'Pm-3n': 223,
  'Pn-3m': 224,
  'Fm-3m': 225,
  'Fm-3c': 226,
  'Fd-3m': 227,
  'Fd-3c': 228,
  'Im-3m': 229,
  'Ia-3d': 230,
  // Special cases
  P121: 3,
  P12_11: 4,
  C121: 5,
  P1m1: 6,
  P1c1: 7,
  C1m1: 8,
  C1c1: 9,
  'P12/m1': 10,
  'P12_1/m1': 11,
  'C12/m1': 12,
  'P12/c1': 13,
  'P12_1/c1': 14,
  'C12/c1': 15,
  'P2/m2/m2/m': 47,
  'P2/n2/n2/n': 48,
  'P2/c2/c2/m': 49,
  'P2/b2/a2/n': 50,
  'P2_1/m2/m2/a': 51,
  'P2/n2_1/n2/a': 52,
  'P2/m2/n2_1/a': 53,
  'P2_1/c2/c2/a': 54,
  'P2_1/b2_1/a2/m': 55,
  'P2_1/c2_1/c2/n': 56,
  'P2/b2_1/c2_1/m': 57,
  'P2_1/n2_1/n2/m': 58,
  'P2_1/m2_1/m2/n': 59,
  'P2_1/b2/c2_1/n': 60,
  'P2_1/b2_1/c2_1/a': 61,
  'P2_1/n2_1/m2_1/a': 62,
  'C2/m2/c2_1/m': 63,
  'C2/m2/c2_1/e': 64,
  'C2/m2/m2/m': 65,
  'C2/c2/c2/m': 66,
  'C2/m2/m2/e': 67,
  'C2/c2/c2/e': 68,
  'F2/m2/m2/m': 69,
  'F2/d2/d2/d': 70,
  'I2/m2/m2/m': 71,
  'I2/b2/a2/m': 72,
  'I2_1/b2_1/c2_1/a': 73,
  'I2_1/m2_1/m2_1/a': 74,
  'P4/m2/m2/m': 123,
  'P4/m2/c2/c': 124,
  'P4/n2/b2/m': 125,
  'P4/n2/n2/c': 126,
  'P4/m2_1/b2/m': 127,
  'P4/m2_1/n2/c': 128,
  'P4/n2_1/m2/m': 129,
  'P4/n2_1/c2/c': 130,
  'P4_2/m2/m2/c': 131,
  'P4_2/m2/c2/m': 132,
  'P4_2/n2/b2/c': 133,
  'P4_2/n2/n2/m': 134,
  'P4_2/m2_1/b2/c': 135,
  'P4_2/m2_1/n2/m': 136,
  'P4_2/n2_1/m2/c': 137,
  'P4_2/n2_1/c2/m': 138,
  'I4/m2/m2/m': 139,
  'I4/m2/c2/m': 140,
  'I4_1/a2/m2/d': 141,
  'I4_1/a2/c2/d': 142,
  'P-312/m': 162,
  'P-312/c': 163,
  'P-32/m1': 164,
  'P-32/c1': 165,
  'R-32/m': 166,
  'R-32/c': 167,
  'P6/m2/m2/m': 191,
  'P6/m2/c2/c': 192,
  'P6_3/m2/c2/m': 193,
  'P6_3/m2/m2/c': 194,
  'P2/m-3': 200,
  'P2/n-3': 201,
  'F2/m-3': 202,
  'F2/d-3': 203,
  'I2/m-3': 204,
  'P2_1/a-3': 205,
  'I2_1/a-3': 206,
  'P4/m-32/m': 221,
  'P4/n-32/n': 222,
  'P4_2/m-32/n': 223,
  'P4_2/n-32/m': 224,
  'F4/m-32/m': 225,
  'F4/m-32/c': 226,
  'F4_1/d-32/m': 227,
  'F4_1/d-32/c': 228,
  'I4/m-32/m': 229,
  'I4_1/a-32/d': 230,
} as const

// Built once at load. Dropping underscores and spaces must not merge two groups' symbols:
// the tests normalize every listed symbol back to its own number.
const COMPACT_TO_SYMBOL = new Map(
  Object.keys(SPACEGROUP_SYMBOL_TO_NUM).map((symbol) => [compact_symbol(symbol), symbol]),
)

export const SPACEGROUP_NUM_TO_SYMBOL = Object.entries(SPACEGROUP_SYMBOL_TO_NUM).reduce<
  Record<number, string>
>((acc, [symbol, num]) => {
  if (!acc[num]) acc[num] = symbol
  return acc
}, {})

// Hermann-Mauguin symbol as HTML: screw-axis subscripts (P6_3mc -> P6<sub>3</sub>mc) and
// rotoinversion overbars (Fm-3m -> Fm3̄m). Formats the standard-setting symbol of whatever
// group normalize_spacegroup resolves the input to (non-standard settings like P2_1/n do
// not resolve); null where it returns null.
export function spacegroup_symbol_html(spacegroup: number | string): string | null {
  const num = normalize_spacegroup(spacegroup)
  if (num === null) return null
  return SPACEGROUP_NUM_TO_SYMBOL[num]
    .replaceAll(/_(?<digit>\d)/g, `<sub>$<digit></sub>`)
    .replaceAll(/-(?<digit>\d)/g, `<span style="text-decoration: overline">$<digit></span>`)
}

// Space groups as numbers (1-230), Hermann-Mauguin symbols or numeric strings, one entry per
// occurrence, or pre-counted as { space_group: count }, which keeps large datasets' payloads
// at one entry per space group (spellings of one group may repeat)
export type SpacegroupData = (number | string)[] | Record<string, number>

// Counts per space group number. Entries normalize_spacegroup can't parse are skipped and
// returned once each in `invalid`, so callers decide whether to warn or report them.
export function count_spacegroups(data: SpacegroupData): {
  counts: Map<number, number>
  invalid: Set<number | string>
} {
  const entries: [number | string, number][] = Array.isArray(data)
    ? data.map((space_group) => [space_group, 1])
    : Object.entries(data)
  const counts = new Map<number, number>()
  const invalid = new Set<number | string>()
  for (const [raw, count] of entries) {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(
        `Space group ${raw} count must be a non-negative integer, got ${count}`,
      )
    }
    const num = normalize_spacegroup(raw)
    if (num === null) invalid.add(raw)
    else if (count) counts.set(num, (counts.get(num) ?? 0) + count)
  }
  return { counts, invalid }
}

interface SpacegroupSunburstMetadata {
  spacegroup: number
  crystal_system: CrystalSystem
  [key: string]: unknown // assignable to SunburstNode's default Record<string, unknown>
}

const is_counts = (
  spacegroups: SpacegroupData | ReadonlyMap<number, number>,
): spacegroups is ReadonlyMap<number, number> => spacegroups instanceof Map

// Build crystal-system -> spacegroup hierarchy data for the Sunburst and Treemap components
// from space groups or from counts per space group number (counts become leaf values).
// Crystal systems are `keep` nodes, so max_children and min_fraction fold only space groups
// into Other. Leaf ids follow the pymatviz spacegroup_sunburst scheme, e.g. "cubic/225".
export function spacegroup_sunburst_data(
  spacegroups: SpacegroupData | ReadonlyMap<number, number>,
): SunburstNode<SpacegroupSunburstMetadata>[] {
  let counts: ReadonlyMap<number, number>
  if (is_counts(spacegroups)) counts = spacegroups
  else {
    const counted = count_spacegroups(spacegroups)
    counts = counted.counts
    if (counted.invalid.size > 0) {
      console.warn(
        `spacegroup_sunburst_data: skipped ${counted.invalid.size} invalid spacegroup(s) (expected numbers 1-230 or Hermann-Mauguin symbols)`,
      )
    }
  }

  // Emit crystal systems in canonical (space group number) order, only those present
  return CRYSTAL_SYSTEMS.flatMap((system) => {
    const nums = sorted_numbers(
      [...counts.keys()].filter((num) => spacegroup_to_crystal_sys(num) === system),
    )
    if (nums.length === 0) return []
    return [
      {
        id: system,
        label: system,
        color: CRYSTAL_SYSTEM_COLORS[system],
        keep: true,
        children: nums.map((num) => ({
          id: `${system}/${num}`,
          label: SPACEGROUP_NUM_TO_SYMBOL[num] ?? `${num}`,
          value: counts.get(num) as number,
          metadata: { spacegroup: num, crystal_system: system },
        })),
      },
    ]
  })
}
