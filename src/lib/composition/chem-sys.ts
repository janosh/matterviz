// Build arity -> chemical-system hierarchy data for the Sunburst and Treemap components
// (what the Python package's chem_sys_hierarchy renders).

// type-only import (erased at runtime, so no import cycle with #lib/plot)
import type { SunburstNode } from '#lib/plot/core/utils/hierarchy-layout.ts'
import { is_elem_symbol } from '#lib/element/helpers.ts'
import { sum } from 'd3-array'
import { extract_formula_elements } from './parse.ts'

interface ChemSysSunburstMetadata {
  chem_sys: string // alphabetically sorted element string, e.g. "Fe-Li-O"
  arity: number // number of distinct elements
  [key: string]: unknown // assignable to SunburstNode's default Record<string, unknown>
}

const ARITY_NAMES = [
  ``,
  `unary`,
  `binary`,
  `ternary`,
  `quaternary`,
  `quinary`,
  `senary`,
  `septenary`,
  `octonary`,
  `nonary`,
  `denary`,
] as const

// || (not ??) so the empty index-0 placeholder also falls through to "0-ary"
export const arity_name = (arity: number): string => ARITY_NAMES[arity] || `${arity}-ary`

// A chemical system counted `count` times, optionally under one of its formulas
export interface ChemSysCount {
  chem_sys: string // elements in any order, e.g. "Li-Fe-O"
  formula?: string // adds a formula leaf under the system
  count: number
}

// Build arity -> chemical-system (-> formula) hierarchy data from chemical systems
// ("Li-Fe-O") and/or formulas ("LiFePO4"), one string per occurrence, or from counted
// systems. Systems are normalized to alphabetical element order, so "O-Li" and "Li2O" both
// count toward "Li-O", and sorted by count within each arity. A system gets formula leaves
// (in input order) once any of its counts names a formula; its counts without one then
// share the leaf named like the system. Ids follow the "<arity>/<system>/<formula>" scheme.
// Entries that name no chemical system, or carry a count that is not a finite number >= 0
// or a formula that is not a string, are skipped with one warning.
export function chem_sys_sunburst_data(
  entries: readonly (string | ChemSysCount)[],
): SunburstNode<ChemSysSunburstMetadata>[] {
  // Inputs are one entry per occurrence, so the same formula typically repeats many
  // times - memoize raw entry -> normalized system (null = invalid) to parse each
  // distinct string only once
  const normalized = new Map<string, string | null>()
  const normalize = (entry: string): string | null => {
    let elements = entry.split(`-`).map((element) => element.trim())
    if (!elements.every(is_elem_symbol)) {
      try {
        elements = extract_formula_elements(entry)
      } catch {
        return null
      }
    }
    if (elements.length === 0) return null
    return [...new Set(elements)].toSorted().join(`-`)
  }

  // system -> leaf label -> count. A count without a formula goes under the system's own
  // name, the same leaf a formula spelled like the system gets, so leaf ids stay unique.
  const counts = new Map<string, Map<string, number>>()
  const with_formulas = new Set<string>() // systems any of whose counts names a formula
  const invalid: (string | ChemSysCount)[] = []
  for (const entry of entries) {
    const {
      chem_sys: raw,
      formula,
      count,
    } = typeof entry === `string` ? { chem_sys: entry, count: 1 } : entry
    let chem_sys = normalized.get(raw)
    if (chem_sys === undefined) {
      chem_sys = normalize(raw)
      normalized.set(raw, chem_sys)
    }
    // a missing, non-finite or negative count would vanish from or subtract from its
    // system's total, and a non-string formula would label a leaf "null"
    if (
      chem_sys === null ||
      !Number.isFinite(count) ||
      count < 0 ||
      (formula !== undefined && typeof formula !== `string`)
    ) {
      invalid.push(entry)
      continue
    }
    if (formula !== undefined) with_formulas.add(chem_sys)
    const leaves = counts.get(chem_sys) ?? new Map<string, number>()
    const leaf = formula ?? chem_sys
    counts.set(chem_sys, leaves.set(leaf, (leaves.get(leaf) ?? 0) + count))
  }
  if (invalid.length > 0) {
    console.warn(
      `chem_sys_sunburst_data: skipped ${invalid.length} invalid entr${
        invalid.length === 1 ? `y` : `ies`
      }, the first being ${JSON.stringify(invalid[0])} (expected chemical systems like "Li-Fe-O" or formulas like "LiFePO4"; a counted entry needs a finite count >= 0 and, if it names a formula, a string)`,
    )
  }

  // One composite sort (arity ascending, then count descending) puts systems in
  // final order; consecutive same-arity runs then collapse into one branch each
  const sorted = [...counts]
    .map(([chem_sys, leaves]) => ({
      chem_sys,
      leaves,
      count: sum(leaves.values()),
      arity: chem_sys.split(`-`).length,
    }))
    .toSorted((sys_a, sys_b) => sys_a.arity - sys_b.arity || sys_b.count - sys_a.count)
  const roots: SunburstNode<ChemSysSunburstMetadata>[] = []
  let branch: SunburstNode<ChemSysSunburstMetadata> | undefined
  for (const { chem_sys, leaves, count, arity } of sorted) {
    const name = arity_name(arity)
    if (branch?.id !== name) {
      branch = { id: name, label: name, children: [] }
      roots.push(branch)
    }
    const id = `${name}/${chem_sys}`
    const node = { id, label: chem_sys, metadata: { chem_sys, arity } }
    // Formula leaves carry the counts: a branch value on top would count them twice under
    // value_mode 'remainder'. Counts without a formula sit beside them under the system's name
    branch.children?.push(
      with_formulas.has(chem_sys)
        ? {
            ...node,
            children: [...leaves].map(([leaf, value]) => ({
              id: `${id}/${leaf}`,
              label: leaf,
              value,
            })),
          }
        : { ...node, value: count },
    )
  }
  return roots
}
