// Worker-safe entry stability predicates shared by hull thermodynamics and UI helpers.
import type { ElementSymbol } from '#lib/element/types.ts'
import type { PhaseData, StabilityClass, StabilityComparison } from './types.ts'

export const HULL_STABILITY_TOL = 1e-6

// Raw hull distances within HULL_STABILITY_TOL of 0 snap to 0 (round-off on hull vertices),
// so every consumer compares stability without a tolerance. Entries on the hull clamp
// negative distances to 0; excluded entries keep theirs (below the hull: they would lower it).
export function compute_hull_stability(
  raw_distance: number | undefined,
  exclude_from_hull?: boolean,
): { e_above_hull: number | undefined; is_stable: boolean | undefined } {
  if (raw_distance === undefined || !Number.isFinite(raw_distance)) {
    return { e_above_hull: undefined, is_stable: undefined }
  }
  const dist = Math.abs(raw_distance) < HULL_STABILITY_TOL ? 0 : raw_distance
  if (exclude_from_hull) return { e_above_hull: dist, is_stable: false }
  const e_above_hull = Math.max(0, dist)
  return { e_above_hull, is_stable: e_above_hull <= HULL_STABILITY_TOL }
}

type ScoredEntry = { entry_id?: string; e_above_hull?: number; is_synthetic?: boolean }

// Classify entries' stability on a predicted hull against a reference hull (e.g. ML vs DFT or
// two functionals), pairing entries by entry_id (synthetic corners and entries without one are
// skipped). Stable means e_above_hull <= stability_threshold (compute_hull_stability already
// snapped round-off to 0), so excluded entries below the reference hull count as stable and a
// negative threshold selects only those. A reference entry needs a finite e_above_hull and a
// partner with a non-NaN one, else it counts in n_unscored (map a missing prediction to
// +Infinity to score it as predicted unstable). F1 = 2TP / (2TP + FP + FN): 0 without TP, NaN
// only when TP + FP + FN = 0, like sklearn. Throws on duplicate entry_ids and a non-finite
// threshold.
// Build both hulls on one energy route (energy_source_mode: 'on-the-fly', or strip
// e_form_per_atom/e_above_hull from both), else formation energies relative to other unary
// references shift one hull and give spurious FP/FN. To score only candidates against shared
// known phases, drop entry_id from the shared ones and give candidates exclude_from_hull: true.
// To draw: stamp `stability_class: classes.get(entry.entry_id)` on entries and pass
// entry_category={STABILITY_CLASS_CATEGORY}; FPs sit above the reference hull, so raise
// max_hull_dist_show_phases to show them all.
export function compare_stability(
  reference: readonly ScoredEntry[],
  predicted: readonly ScoredEntry[],
  { stability_threshold = 0 }: { stability_threshold?: number } = {},
): StabilityComparison {
  if (!Number.isFinite(stability_threshold)) {
    throw new RangeError(`stability_threshold must be finite, got ${stability_threshold}`)
  }
  const index = (entries: readonly ScoredEntry[], side: string) => {
    const dists = new Map<string, number>() // undefined e_above_hull as NaN
    for (const { entry_id, e_above_hull, is_synthetic } of entries) {
      if (is_synthetic || entry_id === undefined) continue
      if (dists.has(entry_id))
        throw new Error(`duplicate entry_id "${entry_id}" in ${side} entries`)
      dists.set(entry_id, e_above_hull ?? NaN)
    }
    return dists
  }
  const ref_dists = index(reference, `reference`)
  const pred_dists = index(predicted, `predicted`)
  const classes = new Map<string, StabilityClass>()
  const counts: Record<StabilityClass, number> = { TP: 0, FP: 0, FN: 0, TN: 0 }
  for (const [entry_id, true_dist] of ref_dists) {
    const pred_dist = pred_dists.get(entry_id) ?? NaN
    if (!Number.isFinite(true_dist) || Number.isNaN(pred_dist)) continue
    const pred_stable = pred_dist <= stability_threshold
    const true_stable = true_dist <= stability_threshold
    const cls = `${pred_stable === true_stable ? `T` : `F`}${pred_stable ? `P` : `N`}` as const
    classes.set(entry_id, cls)
    counts[cls]++
  }
  const { TP, FP, FN, TN } = counts
  return {
    classes,
    counts,
    n_unscored: ref_dists.size - classes.size,
    precision: TP / (TP + FP), // 0/0 = NaN
    recall: TP / (TP + FN),
    f1: (2 * TP) / (2 * TP + FP + FN),
    accuracy: (TP + TN) / classes.size,
  }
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
