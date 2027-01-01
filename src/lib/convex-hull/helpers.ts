import { is_finite_number } from '#lib/utils.ts'
import { format_num } from 'svelte-widgets/format'
import { HIGHLIGHT } from '#lib/colors/index.ts'
import type { CompositionType } from '#lib/composition/index.ts'
import { is_elem_symbol } from '#lib/element/helpers.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import { format_amount } from '#lib/composition/format.ts'
import { count_atoms_in_composition } from '#lib/composition/reduce.ts'
import {
  drop_cached_hull_data,
  entry_has_temp_data,
  get_energy_per_atom,
  get_hull_decomposition,
  type LowestEnergyMixture,
  system_fractions,
} from './thermodynamics.ts'
import { hull_plot_position, type HullModel } from './model.ts'
import { element_core } from '#lib/element/core.ts'
import { format_fractional } from '#lib/labels.ts'
import { array_extent, array_max, type Point3D } from '#lib/math.ts'
import { bisectLeft, bisectRight } from 'd3-array'
import { resolve_color_scale } from '#lib/plot/core/scales.ts'
import type { ColorScale } from '#lib/plot/core/types.ts'
import type { Rect } from '#lib/plot/core/layout.ts'
import { DEFAULT_FONT_SPEC, measure_text_line } from '#lib/plot/core/text-metrics.ts'
import type {
  ConvexHullConfig,
  ConvexHullEntry,
  EntryCategoryConfig,
  HighlightStyle,
  HullAnnotations,
  HullMark,
  HullOverlay,
  MarkerSymbol,
  PhaseData,
  StabilityComparison,
} from './types.ts'
import { DEFAULT_HULL_COLORS, STABILITY_COMPARISON_LABELS } from './types.ts'
import type { InfoPaneCard } from '#lib/overlays/index.ts'
import { entry_is_stable, unary_element } from './entry-stability.ts'

export {
  compare_stability,
  compute_hull_stability,
  entry_is_stable,
  get_arity,
  HULL_STABILITY_TOL,
  is_on_hull,
  is_unary_entry,
} from './entry-stability.ts'

type StabilityEntry = { is_stable?: boolean; e_above_hull?: number }

// Finite hull distances only: NaN/undefined would otherwise poison every range below
const finite_hull_dists = (entries: readonly StabilityEntry[]): number[] =>
  entries.map((entry) => entry.e_above_hull).filter(is_finite_number)

// [min, max] energy above hull across entries, for ColorBar ranges (max floored at 0.1)
export const hull_distance_range = (entries: readonly StabilityEntry[]): [number, number] => {
  const dists = finite_hull_dists(entries)
  if (dists.length === 0) return [0, 0.1]
  const [min_dist, max_dist] = array_extent(dists)
  return [min_dist, Math.max(max_dist, 0.1)]
}

// Whether to plot an entry at a given max hull distance: stable, or a finite distance
// within max_dist. Unknown distance (undefined) is excluded, not treated as 0/stable.
export const entry_within_hull_dist = (entry: StabilityEntry, max_dist: number): boolean =>
  entry_is_stable(entry) ||
  (typeof entry.e_above_hull === `number` && entry.e_above_hull <= max_dist)

// === Entry category helpers (generic categorical classification) ===

// Loose entry shape for category resolution (any PhaseData-like object qualifies)
type CategorySource = Pick<PhaseData, `data` | `attributes`>

// Canonical category value: case-insensitive match on config.markers keys, then aliases
function normalize_category_value(raw: unknown, config: EntryCategoryConfig): string | null {
  if (typeof raw !== `string`) return null
  const lower = raw.trim().toLowerCase()
  if (!lower) return null
  const canonical = Object.keys(config.markers).find((value) => value.toLowerCase() === lower)
  if (canonical) return canonical
  const alias = config.aliases?.[lower]
  return alias && alias in config.markers ? alias : null
}

// An entry's category: the first *recognized* value of config properties in order, each looked
// up top-level, then in pymatgen `data` and MP `attributes` (so `magnetic_ordering` anywhere
// beats a generic `ordering`). Unrecognized values (MP's ordering='Unknown') fall through.
export function get_entry_category(
  entry: CategorySource,
  config: EntryCategoryConfig | null,
): string | null {
  if (!config) return null
  const props = Array.isArray(config.property) ? config.property : [config.property]
  for (const prop of props) {
    for (const source of [entry as Record<string, unknown>, entry.data, entry.attributes]) {
      if (!source) continue
      const value = normalize_category_value(source[prop], config)
      if (value) return value
    }
  }
  return null
}

type CategoryStyle = { marker?: MarkerSymbol; color?: string }
// Default marker shapes and colors by category (an explicit entry.marker or entry.color wins
// for its own field). Returns the input array unchanged when nothing was assigned.
export function apply_category_style<Entry extends PhaseData & CategoryStyle>(
  entries: Entry[],
  config: EntryCategoryConfig | null,
): (Entry & CategoryStyle)[] {
  if (!config) return entries
  let any_assigned = false
  const result = entries.map((entry) => {
    const value = get_entry_category(entry, config)
    if (!value) return entry
    const marker = entry.marker ?? config.markers[value]
    const color = entry.color ?? config.colors?.[value]
    if (marker === entry.marker && color === entry.color) return entry
    any_assigned = true
    return { ...entry, marker, ...(color && { color }) }
  })
  return any_assigned ? result : entries
}

// Entries shown given the stable/unstable toggles and hidden category values
export const visible_entries = <Entry extends StabilityEntry & CategorySource>(
  entries: readonly Entry[],
  show_stable: boolean,
  show_unstable: boolean,
  category: EntryCategoryConfig | null,
  hidden_categories: readonly string[],
): Entry[] =>
  entries.filter((entry) => {
    if (!(entry_is_stable(entry) ? show_stable : show_unstable)) return false
    if (!category || hidden_categories.length === 0) return true
    const value = get_entry_category(entry, category)
    return value === null || !hidden_categories.includes(value)
  })

// Energy color scale factory (shared)
export function get_energy_color_scale(
  color_mode: `stability` | `energy`,
  color_scale: ColorScale, // unset value_range ends fit the entries' hull distances
  plot_entries: { e_above_hull?: number }[],
): ((value: number) => string) | null {
  if (color_mode !== `energy` || finite_hull_dists(plot_entries).length === 0) return null
  return resolve_color_scale(color_scale, hull_distance_range(plot_entries)).color_fn
}

// Point color resolver (shared): an entry's own color wins in every mode
export function get_point_color_for_entry(
  entry: { is_stable?: boolean; e_above_hull?: number; color?: string },
  color_mode: `stability` | `energy`,
  colors: ConvexHullConfig[`colors`] | undefined,
  energy_scale: ((value: number) => string) | null,
): string {
  if (entry.color) return entry.color
  if (color_mode === `stability`) {
    const key = entry_is_stable(entry) ? `stable` : `unstable`
    return colors?.[key] ?? DEFAULT_HULL_COLORS[key]
  }
  return energy_scale && typeof entry.e_above_hull === `number`
    ? energy_scale(entry.e_above_hull)
    : `#666`
}

// Compute a consistent max energy threshold for controls (shared)
export function compute_max_hull_dist_in_data(
  processed_entries: readonly PhaseData[],
): number {
  if (processed_entries.length === 0) return 0.5
  const max_hull_dist = Math.max(0, array_max(finite_hull_dists(processed_entries)))
  return Math.max(0.1, max_hull_dist + 0.001)
}

// Hull distance threshold by entry count: all for ≤25, static default for ≥100, else blended
export function compute_auto_hull_dist_threshold(
  n_entries: number,
  max_hull_dist_in_data: number,
  static_default: number,
): number {
  const [LOW, HIGH] = [25, 100]
  if (n_entries <= LOW) return max_hull_dist_in_data
  if (n_entries >= HIGH) return static_default
  const frac = (n_entries - LOW) / (HIGH - LOW)
  return max_hull_dist_in_data * (1 - frac) + static_default * frac
}

// Threshold to apply when the data source changes (undefined = leave as is), preserving a
// user adjustment away from the previous auto value
export function auto_threshold_reset(default_threshold: number) {
  let source: unknown
  let auto_threshold = default_threshold
  let initialized = false
  return (next_source: unknown, current_threshold: number, next_auto_threshold: number) => {
    if (initialized && next_source === source) return undefined
    const user_changed = initialized && Math.abs(current_threshold - auto_threshold) > 0.001
    source = next_source
    auto_threshold = next_auto_threshold
    initialized = true
    return user_changed ? undefined : next_auto_threshold
  }
}

// The entry in `entries` that is the same logical entry as `entry` (by id, else identity)
export function current_entry<Entry extends { entry_id?: string }>(
  entry: { entry_id?: string } | null | undefined,
  entries: readonly Entry[],
): Entry | null {
  if (!entry) return null
  if (entry.entry_id) {
    return entries.find((candidate) => candidate.entry_id === entry.entry_id) ?? null
  }
  return entries.find((candidate) => candidate === entry) ?? null
}

// Same object or same entry_id. The id check is proxy-safe: a raw entry equals its $state
// proxy, else the selection effect reassigns forever (effect_update_depth_exceeded).
export function same_entry<Entry extends { entry_id?: string }>(
  entry_a: Entry | null | undefined,
  entry_b: Entry | null | undefined,
): boolean {
  if (entry_a === entry_b) return true
  if (!entry_a || !entry_b) return false
  return entry_a.entry_id != null && entry_a.entry_id === entry_b.entry_id
}

// Hulls can use pseudo-components as well as element symbols. Only positive amounts
// contribute to either the numerator or the denominator.
function fractional_amounts(composition: Record<string, number>): [string, number][] {
  const amounts = Object.entries(composition).filter(([, amount]) => amount > 0)
  const total = amounts.reduce((sum, [, amount]) => sum + amount, 0)
  for (const pair of amounts) pair[1] /= total
  return amounts
}

// The composition with its open elements, which `composition` drops: LiCoO2, not LiCo
export const full_composition = (entry: PhaseData): CompositionType =>
  entry.full_composition ?? entry.composition

// Pseudo-component keys (Li2O) are no elements, so those entries go by their own label
export const has_element_keys = (composition: CompositionType): boolean =>
  Object.keys(composition).every(is_elem_symbol)

export function tooltip_composition(entry: PhaseData) {
  const composition = full_composition(entry)
  const symbol = unary_element({ ...entry, composition })
  return {
    symbol,
    name: symbol && element_core.get(symbol)?.name,
    fractions: symbol ? [] : fractional_amounts(composition),
  }
}

// Plain-text summary of an entry (copied to the clipboard on double click)
export function build_entry_tooltip_text(
  entry: PhaseData,
  category: EntryCategoryConfig | null,
): string {
  const { symbol, name, fractions } = tooltip_composition(entry)
  let text = symbol
    ? `${symbol}${name ? ` (${name})` : ``}\n`
    : `${entry.name ?? entry.reduced_formula ?? ``}\n`

  if (fractions.length > 1) {
    const labels = fractions.map(([elem, frac]) => `${elem}: ${format_fractional(frac)}`)
    text += `Composition: ${labels.join(`, `)}\n`
  }

  // Plain text for the clipboard: no markup, and no absolute energy passed off as E_form
  if (entry.e_above_hull !== undefined) {
    text += `E_above_hull: ${format_num(entry.e_above_hull, `.3~`)} eV/atom\n`
  }
  if (entry.e_form_per_atom !== undefined) {
    text += `E_form: ${format_num(entry.e_form_per_atom, `.3~`)} eV/atom`
  }
  const category_value = get_entry_category(entry, category)
  if (category && category_value) text += `\n${category.label}: ${category_value}`
  if (entry.entry_id) text += `\nID: ${entry.entry_id}`
  return text
}

// Shared CSS custom-property block for hull wrapper styling (2D/3D/4D)
export const hull_style_css = (colors: ConvexHullConfig[`colors`] | undefined): string =>
  `--hull-stable-color: ${colors?.stable ?? DEFAULT_HULL_COLORS.stable}; --hull-unstable-color: ${colors?.unstable ?? DEFAULT_HULL_COLORS.unstable}`

const DEFAULT_HIGHLIGHT_STYLE: Required<HighlightStyle> = {
  effect: `pulse`,
  color: HIGHLIGHT.emphasis,
  size_multiplier: 1.8,
  opacity: 0.85,
  pulse_speed: 3,
}

export const merge_highlight_style = (
  custom_style: HighlightStyle | undefined,
): Required<HighlightStyle> => ({ ...DEFAULT_HIGHLIGHT_STYLE, ...custom_style })

// Predicate for entries matching any item in highlighted_list: a string matches entry_id or
// structure_id, an object its structure_id if present, else its defined entry_id. Built once
// per list, so canvases test every point per frame in O(1).
export function highlight_matcher<T extends { entry_id?: string; structure_id?: string }>(
  highlighted_list: readonly (string | T)[],
): (entry: T) => boolean {
  if (highlighted_list.length === 0) return () => false
  const entry_ids = new Set<string | undefined>()
  const structure_ids = new Set<string | undefined>()
  for (const item of highlighted_list) {
    if (typeof item === `string`) {
      entry_ids.add(item)
      structure_ids.add(item)
    } else if (item?.structure_id) structure_ids.add(item.structure_id)
    else if (item?.entry_id !== undefined) entry_ids.add(item.entry_id)
  }
  return ({ entry_id, structure_id }) =>
    [entry_id, structure_id].some(Boolean) &&
    (entry_ids.has(entry_id) || structure_ids.has(structure_id))
}

// === Polymorph statistics ===

export interface PolymorphStats {
  total: number
  higher: number
  lower: number
  equal: number
}

// Energy metric types for consistent polymorph comparison
type EnergyMetric = `e_form_per_atom` | `energy_per_atom` | `e_above_hull` | null

// Energy per atom with the MP correction (as the hull uses it), null when the entry has no
// finite energy or no atoms
function compute_energy_per_atom(entry: PhaseData): number | null {
  const energy_per_atom = get_energy_per_atom(entry)
  return is_finite_number(energy_per_atom) ? energy_per_atom : null
}

// Energy per metric (null if unavailable), keys in preference order. Absolute energies come
// before e_above_hull since same-composition polymorphs on the hull all have e_above_hull=0.
const METRIC_ENERGY: Record<
  Exclude<EnergyMetric, null>,
  (entry: PhaseData) => number | null
> = {
  e_form_per_atom: (entry) =>
    is_finite_number(entry.e_form_per_atom) ? entry.e_form_per_atom : null,
  energy_per_atom: compute_energy_per_atom,
  e_above_hull: (entry) => (is_finite_number(entry.e_above_hull) ? entry.e_above_hull : null),
}

const fractional_composition_key = ({ composition }: Pick<PhaseData, `composition`>): string =>
  fractional_amounts(composition)
    .toSorted(([elem_a], [elem_b]) => elem_a.localeCompare(elem_b))
    .map(([elem, frac]) => `${elem}:${frac.toFixed(6)}`)
    .join(`|`)

// The first metric EVERY entry in a composition group can provide, else null
const select_group_energy_metric = (polymorphs: PhaseData[]): EnergyMetric =>
  (Object.keys(METRIC_ENERGY) as Exclude<EnergyMetric, null>[]).find((metric) =>
    polymorphs.every((entry) => METRIC_ENERGY[metric](entry) !== null),
  ) ?? null

// One label target per normalized composition (polymorphs and supercell formulas share a
// spot): the lowest by the group's common energy metric, else the first entry
export function get_composition_label_entries<T extends PhaseData>(entries: Iterable<T>): T[] {
  const groups = Map.groupBy(entries, fractional_composition_key)
  groups.delete(``) // empty compositions have no position to label
  return Array.from(groups.values(), (group) => {
    const metric = select_group_energy_metric(group)
    if (!metric) return group[0]
    const energy = (entry: T) => METRIC_ENERGY[metric](entry) ?? Infinity
    return group.reduce((best, entry) => (energy(entry) < energy(best) ? entry : best))
  })
}

// Polymorph stats keyed by entry_id: rank each composition's energies once, then exclude
// same-ID entries by their ranks
export function compute_all_polymorph_stats(
  all_entries: PhaseData[],
): Map<string, PolymorphStats> {
  const stats_map = new Map<string, PolymorphStats>()
  const zero_stats = { total: 0, higher: 0, lower: 0, equal: 0 }
  const composition_groups = Map.groupBy(all_entries, (entry) =>
    fractional_composition_key({ composition: full_composition(entry) }),
  )
  for (const polymorphs of composition_groups.values()) {
    const group_metric = select_group_energy_metric(polymorphs)
    if (group_metric === null) {
      for (const entry of polymorphs) {
        if (entry.entry_id) stats_map.set(entry.entry_id, zero_stats)
      }
      continue
    }

    // The selected metric is finite for every entry, including anonymous competitors.
    const ranked = polymorphs.map((entry) => ({
      id: entry.entry_id,
      energy: METRIC_ENERGY[group_metric](entry) as number,
    }))
    const ascending = (left: number, right: number) => left - right
    const energies = ranked.map(({ energy }) => energy).toSorted(ascending)
    for (const [identifier, same_id] of Map.groupBy(ranked, (entry) => entry.id)) {
      if (!identifier) continue
      // Duplicate IDs retain the last entry's result, excluding every copy of that ID.
      const energy = same_id[same_id.length - 1].energy
      const own = same_id.map((entry) => entry.energy).toSorted(ascending)
      const total = energies.length - own.length
      const lower = bisectLeft(energies, energy) - bisectLeft(own, energy)
      const higher = total - (bisectRight(energies, energy) - bisectRight(own, energy))
      stats_map.set(identifier, { total, higher, lower, equal: total - higher - lower })
    }
  }
  return stats_map
}

// === Temperature-dependent free energies (use integer K values for exact matching) ===

// Result of analyzing entries for temperature-dependent data
export interface TemperatureAnalysis {
  has_temp_data: boolean
  available_temperatures: number[] // sorted unique T values (union across all entries)
}

// Snap an unset temperature to the lowest available one, an out-of-range or (without
// interpolation) untabulated one to the nearest (lower on ties)
export function get_valid_temperature(
  temperature: number,
  temps: readonly number[],
  interpolate: boolean,
): number
export function get_valid_temperature(
  temperature: number | undefined,
  temps: readonly number[],
  interpolate: boolean,
): number | undefined
export function get_valid_temperature(
  temperature: number | undefined,
  temps: readonly number[],
  interpolate: boolean,
): number | undefined {
  const [min_temp, max_temp] = [temps[0], temps.at(-1)]
  if (min_temp === undefined || max_temp === undefined || temperature === undefined)
    return min_temp ?? temperature
  const in_range = temperature >= min_temp && temperature <= max_temp
  if (interpolate ? in_range : temps.includes(temperature)) return temperature
  // snap to the nearest available temperature (lower one on ties)
  return temps.reduce((best, temp) =>
    Math.abs(temp - temperature) < Math.abs(best - temperature) ? temp : best,
  )
}

// Union of tabulated temperatures across entries with temperature-dependent free energies
export function analyze_temperature_data(entries: PhaseData[]): TemperatureAnalysis {
  const unique_temperatures = new Set<number>()
  for (const entry of entries) {
    if (!entry_has_temp_data(entry)) continue
    for (const temperature of entry.temperatures ?? []) unique_temperatures.add(temperature)
  }
  const available_temperatures = [...unique_temperatures].toSorted(
    (left_value, right_value) => left_value - right_value,
  )
  return { has_temp_data: available_temperatures.length > 0, available_temperatures }
}

// G(T) interpolated between the tightest bracketing tabulated temperatures (arrays may be
// unsorted); null outside the tabulated range or when the bracket exceeds `max_gap`
export function interpolate_energy_at_temperature(
  entry: PhaseData,
  temperature: number,
  max_gap: number,
): number | null {
  const temps = entry.temperatures ?? []
  const energies = entry.free_energies ?? []
  if (temps.length < 2) return null
  let [temp_below, temp_above] = [-Infinity, Infinity]
  let [energy_below, energy_above] = [0, 0]
  for (const [idx, temp] of temps.entries()) {
    if (temp < temperature && temp > temp_below) {
      temp_below = temp
      energy_below = energies[idx]
    } else if (temp > temperature && temp < temp_above) {
      temp_above = temp
      energy_above = energies[idx]
    }
  }
  if (!Number.isFinite(temp_below) || !Number.isFinite(temp_above)) return null
  if (temp_above - temp_below > max_gap) return null
  const fraction = (temperature - temp_below) / (temp_above - temp_below)
  return energy_below + (energy_above - energy_below) * fraction
}

// Options for temperature filtering
export interface TemperatureFilterOptions {
  // Enable linear interpolation for missing temperatures (default: true)
  interpolate?: boolean
  // Maximum temperature gap (in Kelvin) allowed for interpolation (default: 500K)
  max_interpolation_gap?: number
}

// Entries at temperature T with energy G(T). Entries without temp data keep their static
// energy; ones lacking T are interpolated if enabled and possible, else excluded.
export function filter_entries_at_temperature(
  entries: PhaseData[],
  temperature: number,
  { interpolate = true, max_interpolation_gap = 500 }: TemperatureFilterOptions = {},
): PhaseData[] {
  return entries.flatMap((entry) => {
    if (!entry_has_temp_data(entry)) return [entry] // no temp data: keep static energy
    // free_energies stores per-atom G(T) = E_0K/atom + F_vib/atom; `energy` stays a total so
    // downstream formation energies use G(T) under the same contract as 0 K entries
    const exact_idx = entry.temperatures?.indexOf(temperature) ?? -1
    const energy_per_atom =
      exact_idx !== -1
        ? entry.free_energies?.[exact_idx]
        : interpolate
          ? interpolate_energy_at_temperature(entry, temperature, max_interpolation_gap)
          : null
    if (energy_per_atom == null) return []
    const energy = energy_per_atom * count_atoms_in_composition(entry.composition)
    // G(T) already carries the MP correction; keeping it would double-apply. Everything cached
    // from the 0 K energy goes too, or the hull prefers it.
    return [
      drop_cached_hull_data({
        ...entry,
        energy,
        energy_per_atom,
        correction: undefined,
        energy_adjustments: undefined,
      }),
    ]
  })
}

// Copy of `entry` with only `composition` (cloned) and the listed defined keys, so worker
// payloads and fingerprints never carry structures or calculation metadata
export function slim_phase_entry<Key extends keyof PhaseData>(
  entry: PhaseData,
  keys: readonly Key[],
): Pick<PhaseData, Key | `composition`> {
  const slim = { composition: { ...entry.composition } } as Pick<
    PhaseData,
    Key | `composition`
  >
  for (const key of keys) if (entry[key] !== undefined) slim[key] = entry[key]
  return slim
}

// Derive a display label for a convex hull entry, falling back to the composition in
// `elements` order when reduced_formula and name are both missing.
export function get_entry_label(
  entry: Pick<PhaseData, `reduced_formula` | `name` | `composition`>,
  elements: ElementSymbol[],
): string {
  if (entry.reduced_formula) return entry.reduced_formula
  if (entry.name) return entry.name
  type Pairs = [ElementSymbol, number][]
  return (Object.entries(entry.composition).filter(([, amt]) => amt > 0) as Pairs)
    .toSorted(([el1], [el2]) => elements.indexOf(el1) - elements.indexOf(el2))
    .map(([element, amt]) =>
      Math.abs(amt - 1) < 1e-6 ? element : `${element}${format_amount(amt)}`,
    )
    .join(``)
}

const [TIE_LINE_COLOR, ANNOTATION_COLOR, PROBE_COLOR] = [`#e8590c`, `#c026d3`, `#0d9488`]

// A probed composition with its equilibrium products and hull E_form (eV/atom)
export type HullProbe = { composition: CompositionType } & LowestEnergyMixture<ConvexHullEntry>

// Linked-view overlay in plot coords: dashed tie-lines from an above-hull `focus` to its ringed
// products (atom fractions), the same for a composition `probe` from its point on the hull,
// plus host annotations (skipped with a warning outside the system)
export function build_hull_overlay(
  { entries, elements }: { entries: readonly ConvexHullEntry[]; elements: ElementSymbol[] },
  focus: ConvexHullEntry | null,
  annotations: HullAnnotations | undefined,
  probe: HullProbe | null = null,
): HullOverlay {
  const dim = elements.length
  const overlay: HullOverlay = { segments: [], rings: [] }
  if (dim !== 2 && dim !== 3 && dim !== 4) return overlay
  const add_tie_lines = (from: Point3D, products: HullProbe[`decomposition`]) => {
    for (const { phase, atom_fraction } of products) {
      overlay.segments.push({ from, to: phase, color: TIE_LINE_COLOR, dashed: true })
      const label = format_num(atom_fraction, `.0%`)
      overlay.rings.push({ at: phase, color: TIE_LINE_COLOR, label })
    }
  }
  if (focus) {
    add_tie_lines(focus, get_hull_decomposition(focus, entries, elements)?.decomposition ?? [])
  }
  if (probe) {
    const at = hull_plot_position(probe.composition, probe.energy, elements, dim)
    overlay.rings.push({ at, color: PROBE_COLOR, label: `probe` })
    // a probe on a stable entry is that entry: nothing to tie
    if (probe.decomposition.length > 1) add_tie_lines(at, probe.decomposition)
  }
  const position = (mark: HullMark): Point3D | null => {
    if (!system_fractions(mark.composition, elements)) {
      console.warn(
        `ConvexHull: annotation composition ${JSON.stringify(mark.composition)} is outside the ${elements.join(`-`)} system`,
      )
      return null
    }
    return hull_plot_position(mark.composition, mark.e_form, elements, dim)
  }
  for (const { from, to, color = ANNOTATION_COLOR, dashed = false } of annotations?.lines ??
    []) {
    const [start, end] = [position(from), position(to)]
    if (start && end) overlay.segments.push({ from: start, to: end, color, dashed })
  }
  for (const mark of annotations?.marks ?? []) {
    const at = position(mark)
    if (at)
      overlay.rings.push({ at, color: mark.color ?? ANNOTATION_COLOR, label: mark.label })
  }
  return overlay
}

// An overlay's segment ends and rings along one axis, so plot extents keep annotations (e.g.
// a lower predicted hull) in view
export const overlay_coords = (
  { segments, rings }: HullOverlay,
  axis: `y` | `z`,
): number[] => [
  ...segments.flatMap(({ from, to }) => [from[axis], to[axis]]),
  ...rings.map(({ at }) => at[axis]),
]

const RING_LABEL_FONT = { ...DEFAULT_FONT_SPEC, font_weight: `bold` }
const on_screen = ({ x, y }: { x: number; y: number }) =>
  Number.isFinite(x) && Number.isFinite(y)

// Pixel boxes an overlay (or the hull line) covers once `project` maps its points to the
// screen, so a tooltip can keep clear of the tie-lines and labelled rings it annotates.
// Segments become a chain of small boxes (one box around a diagonal would cover the whole
// triangle beside it). Rings match the SVG/canvas drawing: a 10 px circle and a 12 px bold
// label 13 px right, measured in that font. A point projecting to a non-finite pixel (e.g. an
// annotation's NaN e_form) covers nothing.
export function overlay_rects<Point>(
  {
    segments,
    rings,
  }: {
    segments: readonly { from: Point; to: Point }[]
    rings: readonly { at: Point; label?: string }[]
  },
  project: (point: Point) => { x: number; y: number },
): Rect[] {
  const [step, line_pad, ring_reach, label_height] = [12, 3, 12, 14]
  const rects: Rect[] = []
  for (const { from, to } of segments) {
    const [start, end] = [project(from), project(to)]
    if (!on_screen(start) || !on_screen(end)) continue
    const n_boxes = Math.max(1, Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / step))
    for (let box_idx = 0; box_idx < n_boxes; box_idx++) {
      const [t_start, t_end] = [box_idx / n_boxes, (box_idx + 1) / n_boxes]
      const [x_start, x_end] = [t_start, t_end].map(
        (frac) => start.x + frac * (end.x - start.x),
      )
      const [y_start, y_end] = [t_start, t_end].map(
        (frac) => start.y + frac * (end.y - start.y),
      )
      rects.push({
        x: Math.min(x_start, x_end) - line_pad,
        y: Math.min(y_start, y_end) - line_pad,
        width: Math.abs(x_end - x_start) + 2 * line_pad,
        height: Math.abs(y_end - y_start) + 2 * line_pad,
      })
    }
  }
  for (const { at, label } of rings) {
    const point = project(at)
    if (!on_screen(point)) continue
    const { x, y } = point
    const label_width = label ? 13 + measure_text_line(label, RING_LABEL_FONT).width : 0
    rects.push({
      x: x - ring_reach,
      y: y - Math.max(ring_reach, label_height / 2),
      width: ring_reach + Math.max(ring_reach, label_width),
      height: 2 * Math.max(ring_reach, label_height / 2),
    })
  }
  return rects
}

// Info pane card of a compare_stability result, e.g. for <ConvexHullStats cards={[card]} />:
// TP/FP/FN/TN counts, precision, recall, F1 and accuracy through `format` (default 3
// decimals, – for NaN), then n_unscored when nonzero. `labels` override
// STABILITY_COMPARISON_LABELS per key.
export function stability_comparison_card(
  { counts: { TP, FP, FN, TN }, n_unscored, ...metrics }: StabilityComparison,
  {
    labels: custom_labels,
    format = (value) => (Number.isNaN(value) ? `–` : format_num(value, `.3f`)),
  }: {
    labels?: Partial<typeof STABILITY_COMPARISON_LABELS>
    format?: (value: number) => string
  } = {},
): InfoPaneCard {
  const labels = { ...STABILITY_COMPARISON_LABELS, ...custom_labels }
  // keyed by label key, not text: custom labels may repeat
  const row = (key: keyof typeof labels, value: string) => ({ label: labels[key], value, key })
  const metric_keys = [`precision`, `recall`, `f1`, `accuracy`] as const
  return {
    title: labels.title,
    rows: [
      row(`counts`, [TP, FP, FN, TN].map((count) => format_num(count)).join(` / `)),
      ...metric_keys.map((key) => row(key, format(metrics[key]))),
      ...(n_unscored > 0 ? [row(`unscored`, format_num(n_unscored))] : []),
    ],
  }
}

// A hull's facet edges as annotation lines, e.g. a predicted hull drawn over a reference one
// (they line up only when both hulls use the same open_elements). Edges to a vertex without a
// finite e_form_per_atom are skipped. Empty without facets.
export function hull_tie_lines(
  { entries, facets }: Pick<HullModel, `entries` | `facets`>,
  { color, dashed = true }: { color?: string; dashed?: boolean } = {},
): NonNullable<HullAnnotations[`lines`]> {
  const n_entries = entries.length
  const pair_keys = new Set<number>()
  for (const { vertex_indices } of facets) {
    for (const [pos, idx_a] of vertex_indices.entries()) {
      for (const idx_b of vertex_indices.slice(pos + 1)) {
        pair_keys.add(Math.min(idx_a, idx_b) * n_entries + Math.max(idx_a, idx_b))
      }
    }
  }
  const mark = (idx: number): HullMark | null => {
    const { composition, e_form_per_atom: e_form } = entries[idx]
    return is_finite_number(e_form) ? { composition, e_form } : null
  }
  return [...pair_keys].flatMap((key) => {
    const [from, to] = [mark(Math.floor(key / n_entries)), mark(key % n_entries)]
    return from && to ? [{ from, to, color, dashed }] : []
  })
}
