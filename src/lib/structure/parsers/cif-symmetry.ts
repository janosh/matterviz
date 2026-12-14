import { is_elem_symbol } from '#lib/element/helpers.ts'
import { subscript_digits } from '#lib/labels.ts'
import { hm_joints_agree } from '#lib/symmetry/spacegroups.ts'
import { cif_scalar, is_cif_unset, split_cif_tokens } from './shared.ts'
import database from './cif-settings.json' with { type: 'json' }

type Setting = { hall_number: number; label: string }
export type CifSymmetry = { mode: `listed` | `inferred` | `preview`; settings: Setting[] }

// Counts used as evidence must be complete tokens, including any uncertainty.
export const cell_count = (token: string) =>
  Number(/^\+?(?<integer>\d+)(?:\.0+)?(?:\(\d+\))?$/.exec(token)?.[1])

// Only simple, integral formula sums with an explicit Z can certify a cell.
function formula_counts(formula: string, units: string): Record<string, number> | undefined {
  const count = cell_count(units)
  const sum = formula.replaceAll(/\s/g, ``)
  if (!count || !/^(?:[A-Z][a-z]?\d*)+$/.test(sum)) return undefined
  const counts: Record<string, number> = {}
  for (const [term, element] of sum.matchAll(/(?<element>[A-Z][a-z]?)\d*/g)) {
    const amount = Number(term.slice(element.length) || 1) * count
    if (
      !is_elem_symbol(element) ||
      !Number.isSafeInteger(amount) ||
      !amount ||
      element in counts
    )
      return undefined
    counts[element] = amount
  }
  return counts
}

const compact = (value: string) => value.replaceAll(/[\s_]/g, ``)

// Keep all declarations. Conflicting numbers, axes, origin choices or Hall symbols must
// never silently select the first conventional setting. A double quote in Hall is significant.
// `cell_axes` is the setting the cell metric fits: it settles an R-centred group declared
// without one (`R -3 m` matches both its hexagonal H and rhombohedral R setting).
export function cif_space_group(
  lines: readonly string[],
  lookup: boolean,
  cell_axes?: `H` | `R`,
) {
  const names: string[] = []
  const numbers: number[] = []
  const halls: string[] = []
  const codes: string[] = []
  let magnetic = false
  let duplicate = false
  let formula = ``
  let units = ``
  for (const [idx, line] of lines.entries()) {
    if (
      /^\s*_(?:atom_site_moment|space_group_(?:symop_)?magn|magnetic_space_group)/i.test(line)
    )
      magnetic = true
    const tag =
      /^\s*_(?<tag>symmetry_space_group_name_h-m|space_group_name_h-m(?:_alt|_full)?|symmetry_int_tables_number|space_group_it_number|(?:symmetry_)?space_group_name_hall|space_group_it_coordinate_system_code|chemical_formula_sum|cell_formula_units_z)(?:\s|$)/i
        .exec(line)?.[1]
        ?.toLowerCase()
    if (!tag) continue
    const text = split_cif_tokens(cif_scalar(lines, idx)).join(` `).trim()
    if (!text || is_cif_unset(text)) continue
    duplicate ||=
      (tag.endsWith(`_sum`) && Boolean(formula)) || (tag.endsWith(`_z`) && Boolean(units))
    if (tag.endsWith(`_sum`)) formula = text
    else if (tag.endsWith(`_z`)) units = text
    else if (tag.endsWith(`_hall`)) halls.push(text.replaceAll(/\s+/g, ` `))
    else if (tag.endsWith(`_number`)) numbers.push(cell_count(text))
    else if (tag.endsWith(`_code`)) codes.push(text)
    else {
      // ICSD and others name an R-centred group's setting as a trailing token: `R -3 m H`
      const [name, code] = text.split(`:`)
      const { hm, axes } = /^(?<hm>R.*?)\s+(?<axes>[HR])$/i.exec(name.trim())?.groups ?? {}
      names.push(hm ?? name)
      if (code || axes) codes.push(code || axes)
    }
  }
  const symbol = names.length ? compact(names[0]) : undefined
  const declared =
    names.some((name) => compact(name) !== `P1`) ||
    numbers.some((num) => num !== 1) ||
    halls.some((hall) => hall !== `P 1`)
  const group =
    declared && lookup
      ? (symbol ??
        halls[0] ??
        (Number.isFinite(numbers[0]) ? String(numbers[0]) : `the declared space group`))
      : undefined
  const settings: Setting[] = []
  if (group) {
    for (const [idx, entry] of database.settings.entries()) {
      const { short, full, number, hall, setting } = entry
      if (
        !numbers.every((num) => num === number) ||
        !halls.every((name) => name === hall) ||
        !codes.every((code) => code.toLowerCase() === setting.toLowerCase())
      )
        continue
      if (
        !names.every((name) =>
          [short, full].some(
            (hm) => compact(hm) === compact(name) && hm_joints_agree(name, hm),
          ),
        )
      )
        continue
      // only R-centred groups have H and R settings, both matching a bare `R -3 m`
      if (cell_axes && [`H`, `R`].includes(setting) && setting !== cell_axes) continue
      const label = full.replaceAll(/_\d/g, (sub) => subscript_digits(sub.slice(1)))
      settings.push({
        hall_number: idx + 1,
        label: `${label}${setting ? `:${setting}` : ``} (Hall ${idx + 1})`,
      })
    }
  }
  const counts = group && formula && units ? formula_counts(formula, units) : undefined
  return {
    symbol,
    group,
    settings,
    counts,
    magnetic,
    bad_formula: duplicate || Boolean(group && formula && units && !counts),
  }
}

export const operation_count = (hall_number: number) =>
  database.settings[hall_number - 1].indices.length

export const setting_ops = (hall_number: number) =>
  database.settings[hall_number - 1].indices.map((idx) => database.operations[idx])
