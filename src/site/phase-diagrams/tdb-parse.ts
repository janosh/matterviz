// TDB (Thermodynamic Database) file parser
// Parses CALPHAD TDB files to extract metadata about elements, phases, and parameters

import { ELEM_SYMBOLS } from '#lib/labels.ts'
import type { Vec2 } from '#lib/math.ts'

// Default temperature bounds for TDB parsing (in Kelvin)
const TDB_TEMP_DEFAULTS = {
  min: 298.15, // Room temperature
  max_fallback: 3000, // Fallback when no functions define ranges
  max_range: 5000, // Default max for temperature ranges in FUNCTION bodies
} as const

interface TdbElement {
  symbol: string
  reference_phase: string
  mass: number
  enthalpy: number
  entropy: number
}

interface TdbPhase {
  name: string
  model_hints: string
  sublattice_count: number
  sublattice_sites: number[]
  constituents?: string[][]
}

interface TdbFunction {
  name: string
  expression: string
  temperature_ranges: { min: number; max: number; expr: string }[]
}

interface TdbParameter {
  type: string
  phase: string
  constituents: string[]
  order: number
  expression: string
}

interface TdbData {
  elements: TdbElement[]
  phases: TdbPhase[]
  functions: TdbFunction[]
  parameters: TdbParameter[]
  comments: string[]
}

export interface TdbParseResult {
  data: TdbData
  // Set when exactly two real (non-VA, non-electron) elements are declared
  binary_system?: [string, string]
  // [min, max] in K over all FUNCTION temperature ranges, with defaults when none are given
  temperature_range: Vec2
}

// Parse a TDB file content string. Throws when the content holds no TDB statements at all
// (ELEMENT/PHASE/FUNCTION/PARAMETER), since an "empty database" is always a wrong file.
export function parse_tdb(content: string): TdbParseResult {
  const data: TdbData = {
    elements: [],
    phases: [],
    functions: [],
    parameters: [],
    comments: [],
  }

  // `$` comments run to the end of the physical line. A logical statement runs to `!`,
  // which may occur several times on one line or after several continuation lines.
  const lines = content.split(/\r\n?|\n/).map((line) => {
    const comment = line.indexOf(`$`)
    if (comment === -1) return line.trim()
    data.comments.push(line.slice(comment + 1).trim())
    return line.slice(0, comment).trim()
  })
  const declarations = lines.filter(Boolean).join(` `)
  for (const line of declarations.match(/[^!]+!?/g) ?? []) parse_tdb_line(line.trim(), data)

  const { elements, phases, functions, parameters } = data
  if ([elements, phases, functions, parameters].every((items) => items.length === 0)) {
    throw new Error(
      `Not a TDB file: no ELEMENT, PHASE, FUNCTION or PARAMETER statements in ${content.length} chars`,
    )
  }

  const real_elements = elements.map((element) => element.symbol).filter(is_real_element)
  const binary_system: [string, string] | undefined =
    real_elements.length === 2 ? [real_elements[0], real_elements[1]] : undefined

  // Temperature range: min and max across all FUNCTION ranges (each range has max > min,
  // so the pair can't invert); defaults when no function declares one
  let min_temp = Infinity
  let max_temp = -Infinity
  for (const { temperature_ranges } of functions) {
    for (const { min, max } of temperature_ranges) {
      min_temp = Math.min(min_temp, min)
      max_temp = Math.max(max_temp, max)
    }
  }
  const temperature_range: Vec2 =
    min_temp < Infinity
      ? [min_temp, max_temp]
      : [TDB_TEMP_DEFAULTS.min, TDB_TEMP_DEFAULTS.max_fallback]

  return { data, binary_system, temperature_range }
}

interface LineParser {
  pattern: RegExp
  handler: (match: RegExpMatchArray, data: TdbData) => void
}

// Match whole commands so DEFINE_SYSTEM_DEFAULT ELEMENT is ignored.
const LINE_PARSERS: LineParser[] = [
  {
    // ELEMENT AL FCC_A1 2.698154E-02 4.5773304E+03 2.871870E+01!
    pattern:
      /^ELEMENT\s+(?<symbol>\S+)\s+(?<reference_phase>[^!\s]+)(?:\s+(?<mass>[\d.E+-]+)\s+(?<enthalpy>[\d.E+-]+)\s+(?<entropy>[\d.E+-]+))?/i,
    handler: (match, data) => {
      data.elements.push({
        symbol: match[1].toUpperCase(),
        reference_phase: match[2],
        mass: Number(match[3] ?? 0),
        enthalpy: Number(match[4] ?? 0),
        entropy: Number(match[5] ?? 0),
      })
    },
  },
  {
    // PHASE LIQUID % 1 1.0 !
    pattern: /^PHASE\s+(?<name>\S+)\s+(?<model_hints>%\S*)\s+(?<count>\d+)\s+(?<sites>.+?)!/i,
    handler: (match, data) => {
      const sublattice_sites = match[4].trim().split(/\s+/).map(Number).filter(Number.isFinite)
      data.phases.push({
        name: match[1],
        model_hints: match[2],
        sublattice_count: Number(match[3]),
        sublattice_sites,
      })
    },
  },
  {
    // CONSTITUENT FCC_A1 :AL,ZN : VA : !
    pattern: /^CONSTITUENT\s+(?<spec>[^!]+)!/i,
    handler: (match, data) => {
      // Model suffixes can contain colons. Match the longest declared phase name.
      const spec = match[1].toUpperCase()
      let phase: TdbPhase | undefined
      for (const candidate of data.phases) {
        const { name } = candidate
        if (
          name.length > (phase?.name.length ?? 0) &&
          spec.startsWith(name.toUpperCase()) &&
          spec.slice(name.length).trimStart().startsWith(`:`)
        )
          phase = candidate
      }
      if (!phase) return
      phase.constituents = match[1]
        .slice(phase.name.length)
        .split(`:`)
        .map((sub) =>
          sub
            .split(`,`)
            .map((name) => name.trim())
            .filter(Boolean),
        )
        .filter((sublattice) => sublattice.length > 0)
    },
  },
  {
    // FUNCTION GHSERAL 298.15 expr1; 700 Y expr2; 933.47 Y expr3; 2900 N !
    pattern: /^FUNCTION\s+(?<name>\S+)\s+(?<body>.+?)!/i,
    handler: ([, name, expression], data) => {
      const temperature_ranges = parse_temperature_ranges(expression)
      if (temperature_ranges.length)
        data.functions.push({ name, expression, temperature_ranges })
    },
  },
  {
    // PARAMETER G(LIQUID,AL;0) 298.15 +GHSERAL+11005.029-11.841867*T; 6000 N !
    pattern:
      /^PARAMETER\s+(?<type>\w+)\((?<phase>[^,()]+),(?<sites>[^;()]+);\s*(?<order>\d+)\s*\)\s+(?<expression>.+?)!/i,
    handler: (match, data) => {
      data.parameters.push({
        type: match[1],
        phase: match[2],
        constituents: match[3].split(`,`).map((name) => name.trim()),
        order: Number(match[4]),
        expression: match[5],
      })
    },
  },
]

// Parse temperature ranges from a FUNCTION body: `T_lo expr_1; T_1 Y expr_2; ...; T_hi N`.
// Each `; T Y` closes the previous range at T and opens the next one; `; T N` closes the
// last range at T and ends the function. A body without a final `N` leaves the last range
// open to TDB_TEMP_DEFAULTS.max_range.
function parse_temperature_ranges(body: string): TdbFunction[`temperature_ranges`] {
  const ranges: TdbFunction[`temperature_ranges`] = []
  for (const segment of body.split(`;`)) {
    const temp_match = /^\s*(?<temp>[\d.E+-]+)\s*(?<flag>\b[YN]\b)?\s*(?<expr>.*)$/is.exec(
      segment,
    )
    if (!temp_match?.groups) continue
    const { temp, flag, expr } = temp_match.groups
    const breakpoint = Number(temp)
    if (!Number.isFinite(breakpoint)) continue
    if (ranges.length > 0) ranges[ranges.length - 1].max = breakpoint
    if (flag?.toUpperCase() === `N`) break
    ranges.push({ min: breakpoint, max: TDB_TEMP_DEFAULTS.max_range, expr: expr.trim() })
  }
  // Filter out invalid ranges where max <= min (malformed data)
  return ranges.filter((range) => range.max > range.min)
}

function parse_tdb_line(line: string, data: TdbData): void {
  for (const parser of LINE_PARSERS) {
    const match = line.match(parser.pattern)
    if (match) return parser.handler(match, data)
  }
}

// Get a normalized system name from elements (e.g., "AL-ZN" always alphabetically sorted)
export const get_system_name = (elements: string[]): string =>
  elements
    .filter(is_real_element)
    .map((element) => element.toUpperCase())
    .toSorted()
    .join(`-`)

// Predicate to filter out non-real elements (VA = vacancy, /- = electron)
export const is_real_element = (sym: string): boolean =>
  sym.toUpperCase() !== `VA` && sym !== `/-`

// Known element symbols for parsing concatenated system names (e.g., "CuMg" -> ["CU", "MG"])
const KNOWN_ELEMENTS = new Set(ELEM_SYMBOLS.map((sym) => sym.toUpperCase()))

// Prefer the longest element that leaves a parseable suffix (NBR is N + BR, not NB + R).
export function normalize_system_name(input: string): string {
  const upper = input.toUpperCase()
  const parts = upper.split(/[-_]/).filter(Boolean)
  if (parts.length >= 2) return parts.toSorted().join(`-`)

  const widths = new Uint8Array(upper.length + 1)
  widths[upper.length] = 1 // The empty suffix is valid.
  for (let idx = upper.length - 1; idx >= 0; idx--) {
    if (widths[idx + 2] && KNOWN_ELEMENTS.has(upper.slice(idx, idx + 2))) widths[idx] = 2
    else if (widths[idx + 1] && KNOWN_ELEMENTS.has(upper[idx])) widths[idx] = 1
  }
  if (!widths[0]) return upper
  const elements: string[] = []
  for (let idx = 0; idx < upper.length; idx += widths[idx]) {
    elements.push(upper.slice(idx, idx + widths[idx]))
  }
  return elements.toSorted().join(`-`)
}

// Extract reference/citation from TDB comments
export function extract_tdb_reference(comments: string[]): string | null {
  const ref_keywords = [`reference`, `citation`, `database`, `assessed by`]
  for (const comment of comments) {
    const lower = comment.toLowerCase()
    if (ref_keywords.some((keyword) => lower.includes(keyword))) {
      const ref = comment.replace(/^\$\s*/, ``).trim()
      // Skip incomplete references (must have substantial content after keyword)
      if (ref.length > 30 && !ref.endsWith(`from`)) return ref
    }
  }
  return null
}

// Summarize sublattice models from TDB phases
export function summarize_models(
  phases: { sublattice_count: number; sublattice_sites: number[] }[],
): string {
  const counts = new Map<number, number>()
  for (const phase of phases) {
    counts.set(phase.sublattice_count, (counts.get(phase.sublattice_count) ?? 0) + 1)
  }
  return [...counts.entries()]
    .toSorted(([sl_a], [sl_b]) => sl_a - sl_b)
    .map(([sublattices, count]) => `${count}×${sublattices}-SL`)
    .join(`, `)
}
