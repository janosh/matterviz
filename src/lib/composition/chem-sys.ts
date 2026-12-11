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
// (in input order) once any of its counts names a formula. Ids follow the
// "<arity>/<system>/<formula>" scheme.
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

  // system -> leaf label (undefined: the system itself) -> count
  const counts = new Map<string, Map<string | undefined, number>>()
  let n_invalid = 0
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
    if (chem_sys === null) {
      n_invalid += 1
      continue
    }
    const leaves = counts.get(chem_sys) ?? new Map<string | undefined, number>()
    counts.set(chem_sys, leaves.set(formula, (leaves.get(formula) ?? 0) + count))
  }
  if (n_invalid > 0) {
    console.warn(
      `chem_sys_sunburst_data: skipped ${n_invalid} invalid entr${
        n_invalid === 1 ? `y` : `ies`
      } (expected chemical systems like "Li-Fe-O" or formulas like "LiFePO4")`,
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
    const has_formulas = leaves.size > 1 || !leaves.has(undefined)
    branch.children?.push(
      has_formulas
        ? {
            ...node,
            children: [...leaves].map(([formula = chem_sys, value]) => ({
              id: `${id}/${formula}`,
              label: formula,
              value,
            })),
          }
        : { ...node, value: count },
    )
  }
  return roots
}
