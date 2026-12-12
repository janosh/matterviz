// Worker-safe entry stability predicates shared by hull thermodynamics and UI helpers.
import type { ElementSymbol } from '#lib/element/types.ts'
import type { PhaseData } from './types.ts'

export const HULL_STABILITY_TOL = 1e-6

export function compute_hull_stability(
  raw_distance: number | undefined,
  exclude_from_hull?: boolean,
): { e_above_hull: number | undefined; is_stable: boolean | undefined } {
  if (raw_distance === undefined || !Number.isFinite(raw_distance)) {
    return { e_above_hull: undefined, is_stable: undefined }
  }
  if (exclude_from_hull) return { e_above_hull: raw_distance, is_stable: false }
  const e_above_hull =
    Math.abs(raw_distance) < HULL_STABILITY_TOL ? 0 : Math.max(0, raw_distance)
  return { e_above_hull, is_stable: e_above_hull <= HULL_STABILITY_TOL }
}

type StabilityEntry = { is_stable?: boolean; e_above_hull?: number }

export const entry_is_stable = (entry: StabilityEntry): boolean =>
  entry.is_stable === true ||
  (entry.is_stable !== false && Math.abs(entry.e_above_hull ?? Infinity) <= HULL_STABILITY_TOL)

export const is_on_hull = (entry: PhaseData): boolean =>
  !entry.exclude_from_hull && entry_is_stable(entry)

// Explicit zero amounts occur in dense composition tables. Compact the keys in place
// so checking arity and identifying an element use the same definition of presence.
export function active_elements({ composition }: PhaseData): ElementSymbol[] {
  const keys = Object.keys(composition) as ElementSymbol[]
  let count = 0
  for (const key of keys) if ((composition[key] ?? 0) > 0) keys[count++] = key
  if (count < keys.length) keys.length = count
  return keys
}

export function present_elements(entries: readonly PhaseData[]): Set<ElementSymbol> {
  const elements = new Set<ElementSymbol>()
  for (const entry of entries)
    for (const element of active_elements(entry)) elements.add(element)
  return elements
}

export function unary_element(entry: PhaseData): ElementSymbol | null {
  const elements = active_elements(entry)
  return elements.length === 1 ? elements[0] : null
}

export const get_arity = (entry: PhaseData): number => active_elements(entry).length
export const is_unary_entry = (entry: PhaseData): boolean => unary_element(entry) !== null
