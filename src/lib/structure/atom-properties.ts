import { available_site_vector_keys, numeric_sites } from './site.ts'
import { try_parse_vec3, vector_reader } from './vectors.ts'
// Utility functions for computing atom properties and applying color scales

import { type ColorScaleType, COLOR_SCALE_TYPES, is_color_scale } from '#lib/colors/index.ts'
import { compute_coordination_nums } from '#lib/coordination/compute-coordination.ts'
import { array_extent, sorted_numbers } from '#lib/math.ts'
import { color_interpolator, resolve_color_scale } from '#lib/plot/core/scales.ts'
import type { ColorScale } from '#lib/plot/core/types.ts'
import type { AtomColorMode } from '#lib/settings.ts'
import { ATOM_COLOR_MODE_OPTIONS, DEFAULTS, SETTINGS_CONFIG } from '#lib/settings.ts'
import type { AnyStructure, Site } from '#lib/structure/index.ts'
import { is_plain_object } from 'svelte-widgets/utils'
import type { BondingOptions, BondingStrategy } from '#lib/structure/bonding.ts'
import { get_orig_site_idx } from '#lib/structure/site.ts'
import { CNA_TYPE_COLORS, CNA_TYPE_NAMES } from '#lib/structure-id/compute-cna.ts'
import { CNA_TYPE_PROPERTY } from '#lib/structure-id/compute-structure-id.ts'
import type { WyckoffPos } from '#lib/symmetry/wyckoff.ts'
import { rgb } from 'd3-color'

type SimpleAtomColorMode = Exclude<AtomColorMode, `property` | `custom`>
type AtomColorFn = (site: Site, idx: number) => number | string

interface AtomColorBase {
  color_scale: ColorScale
  scale_type: ColorScaleType
}

// Keyed on `mode` so the fields a mode depends on cannot go missing (`{ mode: 'property' }`
// without a `property_key` would paint every atom the same color).
export type AtomColorConfig =
  | (AtomColorBase & { mode: SimpleAtomColorMode })
  // Site property to color by (OVITO's Color Coding). Vec3 values (force, velocity, ...)
  // are reduced to their magnitude.
  | (AtomColorBase & { mode: `property`; property_key: string })
  // A host's own per-site values. `label` names the coloring in the mode pickers and as the
  // legend title; `value_labels` names values in the legend (keyed by String(value), e.g. the
  // 0/1 of a solid/liquid label).
  | (AtomColorBase & {
      mode: `custom`
      color_fn: AtomColorFn
      label?: string
      value_labels?: Readonly<Record<string, string>>
    })

export interface AtomPropertyColors {
  colors: string[] // Color for each site index
  values: (number | string)[] // Property value for each site index
  min_value?: number // For continuous scales
  max_value?: number // For continuous scales
  unique_values?: (number | string)[] // For categorical scales
}

const GRAY = `#808080`
const DEFAULT_COLOR_SCALE = DEFAULTS.structure.atom_color_scale

const to_hex = (interp_fn: (fraction: number) => string, frac: number) =>
  rgb(interp_fn(frac)).formatHex()
const make_categorical = <T>(
  vals: T[],
  color_scale: ColorScale,
  sort_fn?: (value_a: T, value_b: T) => number,
): { colors: string[]; unique_values: T[] } => {
  const interp_fn = color_interpolator(color_scale)
  const uniq = [...new Set(vals)].toSorted(
    sort_fn ?? ((val_a, val_b) => String(val_a).localeCompare(String(val_b))),
  )
  const map = new Map(
    uniq.map((val, idx) => [
      val,
      to_hex(interp_fn, uniq.length === 1 ? 0.5 : idx / (uniq.length - 1)),
    ]),
  )
  return {
    colors: vals.map((val) => map.get(val) ?? GRAY),
    unique_values: uniq,
  }
}

// The distinct non-NaN values (NaN, a custom color_fn's "no value", breaks a sort comparator),
// ascending. Few (a coordination number) dedupe through a Set; mostly distinct floats sort
// natively first: hashing and comparator-sorting a million took 370 ms per trajectory frame.
function distinct_sorted(vals: readonly number[]): number[] {
  const max_hashed = Math.max(4096, vals.length / 16)
  const distinct = new Set<number>()
  for (const val of vals) if (!Number.isNaN(val) && distinct.add(val).size > max_hashed) break
  if (distinct.size <= max_hashed) return sorted_numbers(distinct)
  const uniq: number[] = []
  // numeric typed-array sort puts NaN last; `+ 0` reads -0 as 0, as a Set stores it
  // oxlint-disable-next-line eslint-plugin-unicorn/no-array-sort -- a fresh copy, sorted in place
  for (const val of Float64Array.from(vals).sort()) {
    if (Number.isNaN(val)) break
    if (val !== uniq.at(-1)) uniq.push(val + 0)
  }
  return uniq
}

const build_prop_colors = (
  vals: number[],
  colors: string[],
  unique_values?: number[],
): AtomPropertyColors => {
  const uniq = unique_values ?? distinct_sorted(vals)
  const min_value = uniq[0]
  const max_value = uniq.at(-1)
  return { colors, values: vals, min_value, max_value, unique_values: uniq }
}

export function apply_color_scale(
  vals: number[],
  color_scale: ColorScale = DEFAULT_COLOR_SCALE,
  type: ColorScaleType = `continuous`,
): { colors: string[]; unique_values?: number[] } {
  if (vals.length === 0) return { colors: [] }
  if (type === `categorical`)
    return make_categorical(vals, color_scale, (val_a, val_b) => val_a - val_b)

  const midpoint = to_hex(color_interpolator(color_scale), 0.5)
  // array_extent skips NaN (a NaN seed made min = max = NaN, slipping past max === min).
  // Non-finite values and an all-NaN extent take the scale midpoint; unset range ends fit vals.
  const {
    color_fn,
    color_scale: {
      value_range: [min, max],
    },
  } = resolve_color_scale(color_scale, () => array_extent(vals))
  const constant_scale = !Number.isFinite(min) || !Number.isFinite(max) || max === min
  if (constant_scale) return { colors: vals.map(() => midpoint) }
  const color_for = (val: number) =>
    Number.isFinite(val) ? rgb(color_fn(val)).formatHex() : midpoint
  // Coordination numbers occupy a short integer range. Evaluate its exact colors once,
  // retaining continuous interpolation for non-integer properties (no quantization).
  if (Number.isInteger(min) && Number.isInteger(max) && max - min <= 256) {
    const integer_colors: (string | undefined)[] = []
    return {
      colors: vals.map((val) =>
        Number.isInteger(val)
          ? (integer_colors[val - min] ??= color_for(val))
          : color_for(val),
      ),
    }
  }
  return { colors: vals.map(color_for) }
}

export const apply_categorical_color_scale = (
  vals: string[],
  color_scale: ColorScale = DEFAULT_COLOR_SCALE,
): { colors: string[]; unique_values: string[] } =>
  vals.length > 0 ? make_categorical(vals, color_scale) : { colors: [], unique_values: [] }

export function get_coordination_colors(
  structure: AnyStructure,
  strategy: BondingStrategy = `electroneg_ratio`,
  color_scale: ColorScale = DEFAULT_COLOR_SCALE,
  type: ColorScaleType = `continuous`,
  bonding_options: BondingOptions = {},
): AtomPropertyColors {
  const { coordination_nums } = compute_coordination_nums(structure, {
    strategy,
    bonding_options,
  })
  const { colors, unique_values } = apply_color_scale(coordination_nums, color_scale, type)
  return build_prop_colors(coordination_nums, colors, unique_values)
}

// Color sites by Wyckoff orbit. `wyckoff_rows` must already be mapped onto `structure`'s site
// indices (map_wyckoff_to_all_atoms for anything but the analyzed cell itself), so a
// conventional/primitive/supercell view colors by where each displayed atom actually sits
// rather than by whatever site shared its index in the analyzed cell. Orbit ids are
// `${multiplicity}${letter}|${element}` (e.g. `4a|Fe`); sites no row claims are `unknown`.
export function get_wyckoff_colors(
  structure: AnyStructure,
  wyckoff_rows: readonly WyckoffPos[],
  color_scale: ColorScale = DEFAULT_COLOR_SCALE,
): AtomPropertyColors {
  const orbit_ids: (string | null)[] = Array(structure.sites.length).fill(null)
  for (const { wyckoff, elem, site_indices } of wyckoff_rows) {
    for (const site_idx of site_indices) {
      if (site_idx < orbit_ids.length) orbit_ids[site_idx] = `${wyckoff}|${elem}`
    }
  }
  // Ramp over the claimed orbits only, then gray-fill unclaimed sites (as property mode does)
  const known = orbit_ids.filter((orbit_id) => orbit_id !== null)
  const { colors: known_colors, unique_values } = apply_categorical_color_scale(
    known,
    color_scale,
  )
  let known_idx = 0
  const colors = orbit_ids.map((orbit_id) =>
    orbit_id === null ? GRAY : known_colors[known_idx++],
  )
  const values = orbit_ids.map((orbit_id) => orbit_id ?? `unknown`)
  return {
    colors,
    values,
    unique_values:
      known.length < orbit_ids.length ? [...unique_values, `unknown`] : unique_values,
  }
}

// POSCAR selective dynamics is a PER-AXIS flag triple, so an atom can be frozen along some axes
// only (`partially fixed`). `unknown` = no flags (the POSCAR parser's too-short coordinate lines).
const SELECTIVE_DYNAMICS_CATEGORIES = [`free`, `partially fixed`, `fixed`, `unknown`] as const
type SelectiveDynamicsCategory = (typeof SELECTIVE_DYNAMICS_CATEGORIES)[number]

// `true` = may relax along that axis (POSCAR `T`), `false` = frozen (`F`). Hand-authored and
// third-party structures also spell flags `T`/`F` or 0/1. Anything else is `unknown` rather
// than a throw, which would blank the whole render over one malformed site property.
const to_relax_flag = (flag: unknown): boolean | undefined => {
  if (typeof flag === `boolean`) return flag
  if (typeof flag !== `string` && typeof flag !== `number`) return undefined
  const key = String(flag).trim().toLowerCase()
  if ([`t`, `true`, `1`].includes(key)) return true
  if ([`f`, `false`, `0`].includes(key)) return false
  return undefined
}

// Array.isArray also rejects the undefined/null of a site that never declared the property
export function categorize_selective_dynamics(value: unknown): SelectiveDynamicsCategory {
  if (!Array.isArray(value) || value.length !== 3) return `unknown`
  const flags = value.map(to_relax_flag)
  if (flags.includes(undefined)) return `unknown`
  if (flags.every(Boolean)) return `free`
  if (flags.some(Boolean)) return `partially fixed`
  return `fixed`
}

export const structure_has_selective_dynamics = (
  structure: AnyStructure | undefined | null,
): boolean => {
  if (!structure) return false
  const columns = numeric_sites.get(structure)
  return columns
    ? columns.length > 0 &&
        (columns.vector_keys.includes(`selective_dynamics`) ||
          Object.hasOwn(columns.scalar_columns ?? {}, `selective_dynamics`))
    : structure.sites.some((site) => site.properties?.selective_dynamics !== undefined)
}

export function get_selective_dynamics_colors(
  structure: AnyStructure,
  color_scale: ColorScale = DEFAULT_COLOR_SCALE,
): AtomPropertyColors {
  if (structure.sites.length === 0) return { colors: [], values: [] }
  const categories = structure.sites.map((site) =>
    categorize_selective_dynamics(site.properties?.selective_dynamics),
  )
  // Order the legend free → partially fixed → fixed (mobility descending) instead of
  // alphabetically, so the color ramp reads as a constraint gradient
  const { colors, unique_values } = make_categorical(
    categories,
    color_scale,
    (cat_a, cat_b) =>
      SELECTIVE_DYNAMICS_CATEGORIES.indexOf(cat_a) -
      SELECTIVE_DYNAMICS_CATEGORIES.indexOf(cat_b),
  )
  return { colors, values: categories, unique_values }
}

// Read one site property as a color-coding scalar: numbers pass through, vec3s (force,
// velocity, ...) contribute their magnitude. null = this site has nothing colorable under
// that key (absent, non-numeric, or non-finite).
function site_property_scalar(site: Site, property_key: string): number | null {
  const value = site.properties?.[property_key]
  if (typeof value === `number`) return Number.isFinite(value) ? value : null
  const vector = try_parse_vec3(value)
  return vector ? Math.hypot(...vector) : null
}

// Loaded finite numbers/vec3s and source-advertised channels, sorted for a stable picker.
// Unloaded channels stay selectable so choosing a coloring property can request its data.
export function get_colorable_property_keys(
  structure: AnyStructure | undefined | null,
): string[] {
  const keys = new Set(structure ? available_site_vector_keys.get(structure) : [])
  const columns = structure && numeric_sites.get(structure)
  if (columns) {
    for (const key of columns.property_keys()) keys.add(key)
  } else
    for (const site of structure?.sites ?? []) {
      for (const key of Object.keys(site.properties ?? {})) {
        if (keys.has(key)) continue
        if (site_property_scalar(site, key) !== null) keys.add(key)
      }
    }
  return [...keys].toSorted((key_a, key_b) => key_a.localeCompare(key_b))
}

const configs_equal = (first: AtomColorConfig, second: AtomColorConfig): boolean =>
  first.mode === second.mode &&
  first.color_scale === second.color_scale &&
  first.scale_type === second.scale_type &&
  (first.mode !== `property` ||
    (second.mode === `property` && first.property_key === second.property_key)) &&
  (first.mode !== `custom` ||
    (second.mode === `custom` &&
      first.color_fn === second.color_fn &&
      first.label === second.label &&
      first.value_labels === second.value_labels))

export const DEFAULT_ATOM_COLOR_CONFIG: AtomColorConfig = {
  mode: `element`,
  color_scale: DEFAULT_COLOR_SCALE,
  scale_type: DEFAULTS.structure.atom_color_scale_type,
}

const is_atom_color_mode = (value: unknown): value is AtomColorMode =>
  typeof value === `string` && ATOM_COLOR_MODE_OPTIONS.some((mode) => mode === value)
const is_color_scale_type = (value: unknown): value is ColorScaleType =>
  typeof value === `string` && COLOR_SCALE_TYPES.some((scale_type) => scale_type === value)
const is_atom_color_fn = (value: unknown): value is AtomColorFn => typeof value === `function`
const is_string_record = (value: unknown): value is Record<string, string> =>
  is_plain_object(value) && Object.values(value).every((entry) => typeof entry === `string`)
const default_scale_type = (mode: AtomColorMode, property_key?: unknown): ColorScaleType =>
  mode === `wyckoff` ||
  mode === `selective_dynamics` ||
  (mode === `property` && property_key === CNA_TYPE_PROPERTY)
    ? `categorical`
    : `continuous`
const element_config = (color_scale: ColorScale): AtomColorConfig => ({
  mode: `element`,
  color_scale,
  scale_type: default_scale_type(`element`),
})

// Normalize untyped/serialized props before rendering.
export function normalize_atom_color_config(config: unknown): AtomColorConfig {
  if (!config || typeof config !== `object` || Array.isArray(config)) {
    return { ...DEFAULT_ATOM_COLOR_CONFIG }
  }
  const candidate = config as Record<string, unknown>
  const mode = is_atom_color_mode(candidate.mode) ? candidate.mode : `element`
  const color_scale = is_color_scale(candidate.color_scale)
    ? candidate.color_scale
    : DEFAULT_ATOM_COLOR_CONFIG.color_scale
  const scale_type = is_color_scale_type(candidate.scale_type)
    ? candidate.scale_type
    : default_scale_type(mode, candidate.property_key)
  const candidate_config = candidate as unknown as AtomColorConfig
  const finalize = (normalized: AtomColorConfig): AtomColorConfig =>
    configs_equal(candidate_config, normalized) ? candidate_config : normalized

  const property_key = typeof candidate.property_key === `string` ? candidate.property_key : ``
  if (mode === `property` && property_key)
    return finalize({ mode, color_scale, scale_type, property_key })
  if (mode === `custom` && is_atom_color_fn(candidate.color_fn)) {
    const { label, value_labels } = candidate
    return finalize({
      mode,
      color_scale,
      scale_type,
      color_fn: candidate.color_fn,
      ...(typeof label === `string` && { label }),
      ...(is_string_record(value_labels) && { value_labels }),
    })
  }
  if (mode === `property` || mode === `custom`) return finalize(element_config(color_scale))
  return finalize({ mode, color_scale, scale_type })
}

// Preserve object identity when unchanged so reactive callers can assign unconditionally.
export const next_atom_color_config = (
  config: AtomColorConfig,
  mode: AtomColorMode,
  property_keys: string[],
  preferred_key?: string,
): AtomColorConfig => {
  const { color_scale } = config
  const finalize = (next: AtomColorConfig): AtomColorConfig =>
    configs_equal(next, config) ? config : next
  if (mode === `property`) {
    if (property_keys.length === 0) return finalize(element_config(color_scale))
    const previous_key =
      preferred_key ?? (`property_key` in config ? config.property_key : undefined)
    const property_key =
      previous_key && property_keys.includes(previous_key) ? previous_key : property_keys[0]
    return finalize({
      mode,
      color_scale,
      scale_type: default_scale_type(mode, property_key),
      property_key,
    })
  }
  if (mode === `custom` && `color_fn` in config) return config
  if (mode === `custom`)
    throw new Error(`Cannot switch to custom atom coloring without a color_fn`)
  return finalize({ mode, color_scale, scale_type: default_scale_type(mode) })
}

// Keep discrete CNA phases on OVITO's stable palette as phases appear or vanish.
const cna_type_palette = (codes: number[]): string[] =>
  codes.map((code) => CNA_TYPE_COLORS[CNA_TYPE_NAMES[code]] ?? GRAY)

// Color atoms by an arbitrary per-site scalar (OVITO's Color Coding). Sites that don't
// declare the key keep a neutral gray and land in an `unknown` legend bucket rather than
// being pinned to one end of the ramp, and they're excluded from the min/max the ColorBar
// shows. An empty result (no site declares the key) tells callers to fall back.
export function get_site_property_colors(
  structure: AnyStructure,
  property_key: string,
  color_scale: ColorScale = DEFAULT_COLOR_SCALE,
  type: ColorScaleType = `continuous`,
): AtomPropertyColors {
  const columns = numeric_sites.get(structure)
  const scalar_column = Object.hasOwn(columns?.scalar_columns ?? {}, property_key)
    ? columns?.scalar_columns?.[property_key]
    : undefined
  const metrics = columns?.display_metrics?.vector_magnitudes
  const magnitudes =
    metrics && Object.hasOwn(metrics, property_key) ? metrics[property_key].values : undefined
  const read_vector = columns && vector_reader(structure, property_key)
  const scalars = columns
    ? Array.from({ length: columns.length }, (_unused, idx) => {
        // Scalars retain their sign and override vectors, even when the scalar is missing.
        if (scalar_column)
          return Number.isFinite(scalar_column[idx]) ? scalar_column[idx] : null
        if (magnitudes) return Number.isNaN(magnitudes[idx]) ? null : magnitudes[idx]
        const vector = read_vector?.(idx)
        return vector ? Math.hypot(...vector) : null
      })
    : structure.sites.map((site) => site_property_scalar(site, property_key))
  const present = scalars.filter((val) => val !== null)
  if (present.length === 0) return { colors: [], values: [] }

  const { colors, unique_values } =
    property_key === CNA_TYPE_PROPERTY && type === `categorical`
      ? { colors: cna_type_palette(present), unique_values: undefined }
      : apply_color_scale(present, color_scale, type)
  const stats = build_prop_colors(present, colors, unique_values)
  if (present.length === scalars.length) return stats

  // Re-expand the ramp over all sites, gray-filling the ones that had nothing to color by
  let present_idx = 0
  return {
    ...stats,
    colors: scalars.map((scalar) => (scalar === null ? GRAY : stats.colors[present_idx++])),
    values: scalars.map((scalar) => scalar ?? `unknown`),
    // a categorical legend lists the gray sites too, so they can be hidden like any value (a
    // continuous one keeps numbers only, its bar has no slot for them)
    ...(type === `categorical` && {
      unique_values: [...(stats.unique_values ?? []), `unknown`],
    }),
  }
}

export function get_custom_colors(
  structure: AnyStructure,
  callback: AtomColorFn,
  color_scale: ColorScale = DEFAULT_COLOR_SCALE,
  type: ColorScaleType = `continuous`,
): AtomPropertyColors {
  const vals = structure.sites.map((site, idx) => callback(site, idx))
  if (vals.every((val) => typeof val === `number`)) {
    const { colors, unique_values } = apply_color_scale(vals, color_scale, type)
    return build_prop_colors(vals, colors, unique_values)
  }
  const strs = vals.map(String)
  const { colors, unique_values } = apply_categorical_color_scale(strs, color_scale)
  return { colors, values: strs, unique_values }
}

export type AtomColorSources = {
  // Cell the displayed structure tiles (cell-transformed, pre-supercell/pre-image). Coordination
  // is computed here so it reflects the infinite crystal, then followed to every displayed copy
  // through its supercell/image provenance. Defaults to the displayed structure itself.
  base?: AnyStructure
  // Index into `base` of a displayed site. Defaults to following both provenance properties
  // (unit_cell_idx, then image_of); a caller whose input structure already carries
  // unit_cell_idx from a supercell built elsewhere must not follow it (see
  // StructureSession.to_base_site_idx).
  to_base_idx?: (site: Site, site_idx: number) => number
  bonding_strategy?: BondingStrategy
  // The scene's bonding_options, so coordination colors count the bonds it draws
  bonding_options?: BondingOptions
  // Wyckoff rows whose site_indices already index the DISPLAYED structure
  wyckoff_rows?: readonly WyckoffPos[]
}

// Re-index colors computed on the base cell onto the displayed sites. Range/legend stats stay
// those of the base cell (a supercell has the same distinct values, image atoms add none).
const expand_to_displayed = (
  base_colors: AtomPropertyColors,
  displayed: AnyStructure,
  to_base_idx: (site: Site, site_idx: number) => number,
): AtomPropertyColors => {
  const base_indices = displayed.sites.map(to_base_idx)
  return {
    ...base_colors,
    colors: base_indices.map((base_idx) => base_colors.colors[base_idx] ?? GRAY),
    values: base_indices.map((base_idx) => base_colors.values[base_idx] ?? `unknown`),
  }
}

// Per-site colors for the DISPLAYED structure, indexed by displayed site. Only coordination is
// remapped through provenance; property/custom/selective modes read each displayed site
// directly, so a caller-supplied supercell carrying per-site data (phonon eigen-displacements,
// ...) colors by that data rather than by whatever its unit-cell ancestor carried.
export function get_atom_colors(
  structure: AnyStructure,
  config: AtomColorConfig,
  {
    base = structure,
    to_base_idx = get_orig_site_idx,
    bonding_strategy = `electroneg_ratio`,
    bonding_options = {},
    wyckoff_rows = [],
  }: AtomColorSources = {},
): AtomPropertyColors {
  const normalized_config = normalize_atom_color_config(config)
  const { mode, color_scale, scale_type } = normalized_config

  if (mode === `coordination`) {
    const on_base = get_coordination_colors(
      base,
      bonding_strategy,
      color_scale,
      scale_type,
      bonding_options,
    )
    return base === structure ? on_base : expand_to_displayed(on_base, structure, to_base_idx)
  }
  if (mode === `wyckoff`) return get_wyckoff_colors(structure, wyckoff_rows, color_scale)
  if (mode === `selective_dynamics`)
    return get_selective_dynamics_colors(structure, color_scale)
  if (mode === `property`)
    return get_site_property_colors(
      structure,
      normalized_config.property_key,
      color_scale,
      scale_type,
    )
  if (mode === `custom`)
    return get_custom_colors(structure, normalized_config.color_fn, color_scale, scale_type)
  // Element mode needs no property colors
  return { colors: [], values: [] }
}

// get_atom_colors with the "nothing to color by" cases folded to null: no structure, element
// mode, or no site declares the property
export function get_property_colors(
  structure: AnyStructure | undefined,
  config: AtomColorConfig,
  sources: AtomColorSources = {},
): AtomPropertyColors | null {
  if (!structure) return null
  const result = get_atom_colors(structure, config, sources)
  return result.colors.length > 0 ? result : null
}

// What the current structure can feed each coloring mode with. Shared by the legend dropdown
// and the controls pane so the two pickers never disagree about which modes are selectable.
export type AtomColorModeContext = {
  has_sym_data: boolean
  has_selective_dynamics: boolean
  colorable_property_keys: readonly string[]
}
// Shared by both pickers; null means selectable.
export const atom_color_mode_unavailable_reason = (
  mode: AtomColorMode,
  { has_sym_data, has_selective_dynamics, colorable_property_keys }: AtomColorModeContext,
): string | null => {
  if (mode === `wyckoff` && !has_sym_data) return `needs symmetry analysis`
  if (mode === `selective_dynamics` && !has_selective_dynamics)
    return `no selective-dynamics flags in this file`
  if (mode === `property` && !colorable_property_keys.length)
    return `no per-atom properties in this file`
  return null
}

// One option list keeps labels, availability, and explanations in sync across both pickers.
export const get_atom_color_mode_options = (
  structure: AnyStructure | undefined | null,
  has_sym_data: boolean,
  colorable_property_keys: readonly string[],
) => {
  const has_selective_dynamics = structure_has_selective_dynamics(structure)
  const context = { has_sym_data, has_selective_dynamics, colorable_property_keys }
  return Object.entries(SETTINGS_CONFIG.structure.atom_color_mode.enum ?? {}).map(
    ([value, label]) =>
      [
        value as AtomColorMode,
        label,
        atom_color_mode_unavailable_reason(value as AtomColorMode, context),
      ] as const,
  )
}
