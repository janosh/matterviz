import type { DisplayMetrics } from './site.ts'
import {
  available_site_vector_keys,
  get_site,
  numeric_sites,
  rebase_motion_flags,
  site_count,
  vector_offset,
} from './site.ts'
import { characteristic_atom_spacing } from './density.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import {
  compute_in_plane_basis,
  EPS,
  IDENTITY_3X3,
  is_finite_matrix3x3,
  is_finite_vec3,
  mul_3x3_vec3,
  normalize_vec,
  rotate_tensor,
} from '#lib/math.ts'
import type { VectorLayerConfig, VectorScaleMode } from '#lib/settings.ts'
import type { AnyStructure, Site } from './index.ts'
import { is_plain_object } from 'svelte-widgets/utils'

// Recognized prefixes for per-site vector data (force, magnetic moment, spin, velocity).
// Both singular and plural forms are accepted. Keys matching exactly or starting
// with one of these followed by `_` (e.g. `force_DFT`) are treated as vectors.
// oxfmt-ignore
const VECTOR_KEY_PREFIXES = [
  `force`, `forces`, `magmom`, `magmoms`, `spin`, `spins`, `velocity`, `velocities`, `phonon`,
  `dipole`,
] as const

// Arrow size convention shared by every arrow renderer: negative sizes are fractions of
// `ref_len` (the arrow's own length, or a common spacing for uniform thickness), positive
// sizes are absolute Å
export const resolve_arrow_size = (size: number, ref_len: number): number =>
  size < 0 ? ref_len * -size : size

// Heads never outrun half their arrow: a vector shorter than twice its head length would
// otherwise keep a full-size head whose tip overshoots the vector's end
export const MAX_HEAD_FRACTION = 0.5

export type ArrowParts = {
  shaft_len: number
  shaft_radius: number
  head_len: number
  head_radius: number
}

// Shaft and head sizes of one instanced arrow of `length` with layer `dimensions` [shaft
// radius, head radius, head length] (sizes as in resolve_arrow_size). The tip lands on the
// vector's end; a capped head shrinks uniformly (radius scaled with its length) and the
// shaft never outgrows it, while an uncapped arrow keeps the configured shaft (wider than
// its head, or headless). arrow_material in arrow-mesh.ts mirrors this formula in TSL.
export function arrow_parts(
  length: number,
  [shaft_size, head_size, head_length]: readonly [number, number, number],
): ArrowParts {
  const full_head_len = resolve_arrow_size(head_length, length)
  const head_len = Math.min(full_head_len, MAX_HEAD_FRACTION * length)
  const head_scale = full_head_len > head_len ? head_len / full_head_len : 1
  const shaft_len = length - head_len
  const head_radius = resolve_arrow_size(head_size, length) * head_scale
  const full_shaft_radius = resolve_arrow_size(shaft_size, shaft_len)
  const shaft_radius =
    head_scale < 1 && head_radius > 0
      ? Math.min(full_shaft_radius, head_radius)
      : full_shaft_radius
  return { shaft_len, shaft_radius, head_len, head_radius }
}

const has_key_prefix = (key: string, prefix: string): boolean =>
  key === prefix || key.startsWith(`${prefix}_`)

// Memoised: the scan below asks this for every property key of every site on every
// trajectory frame, and the set of distinct key names in a session is tiny
const vector_key_memo = new Map<string, boolean>()
export const is_vector_key = (key: string): boolean => {
  let is_vector = vector_key_memo.get(key)
  if (is_vector === undefined) {
    is_vector = VECTOR_KEY_PREFIXES.some((prefix) => has_key_prefix(key, prefix))
    if (vector_key_memo.size >= 1024) vector_key_memo.clear()
    vector_key_memo.set(key, is_vector)
  }
  return is_vector
}

// Default color palette for distinguishing multiple vector layers
// oxfmt-ignore
export const VECTOR_PALETTE = [
  `#e74c3c`, `#3498db`, `#2ecc71`, `#f39c12`, `#9b59b6`, `#1abc9c`,
] as const

// Index tokens (`l0`, `s1`, `m-1`) tell a property's components apart, the rest of the key
// names its category: spin_s0_l1_m-1 is a `spin` component, spin_l0_norm a `spin_norm` one
const INDEX_TOKEN_RE = /^[a-z]-?\d+$/i
export const vector_category = (key: string): string =>
  key
    .split(`_`)
    .filter((token) => !INDEX_TOKEN_RE.test(token))
    .join(`_`) || key

// Vector keys by category, both in first-seen order
export const group_vector_keys = (keys: readonly string[]): Map<string, string[]> =>
  Map.groupBy(keys, vector_category)

// A category's components share one palette color, so its swatch shows what they draw in
export const vector_palette_color = (keys: readonly string[], key: string): string => {
  const category_idx = [...group_vector_keys(keys).keys()].indexOf(vector_category(key))
  return VECTOR_PALETTE[category_idx % VECTOR_PALETTE.length]
}

// MD velocities are much larger than typical force-vector values in supported file units.
// Shorter, thinner defaults keep velocity arrows from overwhelming the structure or cell.
export const vector_display_defaults = (key: string) =>
  [`velocity`, `velocities`].some((prefix) => has_key_prefix(key, prefix))
    ? { scale: 0.05, shaft_radius: 0.2, arrow_head_radius: 0.1, arrow_head_length: 0.1 }
    : { scale: null, shaft_radius: 1, arrow_head_radius: 1, arrow_head_length: 1 }

// Which layer draws by default: magmoms, else spins, else forces, else the first key in
// sort order (velocities, phonons, dipoles). Singular and plural prefixes rank alike, and
// within a prefix the plain vector beats derived categories (spin over spin_norm).
const DEFAULT_LAYERS = [`magmom`, `magmoms`, `spin`, `spins`, `force`, `forces`]
const default_layer_rank = (key: string): number => {
  const idx = DEFAULT_LAYERS.findIndex((prefix) => has_key_prefix(key, prefix))
  if (idx === -1) return DEFAULT_LAYERS.length
  return idx - (idx % 2) + Number(!DEFAULT_LAYERS.includes(vector_category(key)))
}

// Single key → null color (semantic coloring); multiple keys → palette colors. Only the
// highest-priority category draws: stacking every layer on one site buries all of them,
// the rest stay one toggle away.
export const default_vector_configs = (keys: string[]) => {
  const [first_key = ``] = keys.toSorted(
    (left, right) =>
      default_layer_rank(left) - default_layer_rank(right) || compare_vector_keys(left, right),
  )
  const shown_category = vector_category(first_key)
  const categories = keys.map(vector_category)
  const colors = Object.fromEntries(
    [...new Set(categories)].map((name, idx) => [
      name,
      VECTOR_PALETTE[idx % VECTOR_PALETTE.length],
    ]),
  )
  return Object.fromEntries(
    keys.map((key, idx) => [
      key,
      {
        visible: categories[idx] === shown_category,
        color: keys.length > 1 ? colors[categories[idx]] : null,
        scale: vector_display_defaults(key).scale,
      },
    ]),
  )
}

export function try_parse_vec3(val: unknown): Vec3 | null {
  if (is_finite_vec3(val)) return val
  if (typeof val === `number` && isFinite(val)) return [0, 0, val]
  if (!is_plain_object(val)) return null
  if (val[`@class`] === `array`) return try_parse_vec3(val.data) // numpy array in pymatgen JSON
  // pymatgen's Magmom: `moment` in the frame whose z axis is `saxis`, here as its global_moment
  const [moment, saxis] = [try_parse_vec3(val.moment), try_parse_vec3(val.saxis)]
  if (!moment || !saxis?.some(Boolean)) return null // a zero axis points nowhere
  const alpha = Math.atan2(saxis[1], saxis[0])
  const beta = Math.atan2(Math.hypot(saxis[0], saxis[1]), saxis[2])
  const [cos_a, sin_a, cos_b, sin_b] = [alpha, beta].flatMap((angle) => [
    Math.cos(angle),
    Math.sin(angle),
  ])
  const in_plane = moment[0] * cos_b + moment[2] * sin_b
  return [
    in_plane * cos_a - moment[1] * sin_a,
    in_plane * sin_a + moment[1] * cos_a,
    moment[2] * cos_b - moment[0] * sin_b,
  ]
}

// The value as a Cartesian vector, unlike try_parse_vec3 not taking a scalar for one along z
export const as_vec3 = (val: unknown): Vec3 | null =>
  typeof val === `number` ? null : try_parse_vec3(val)

// Properties that only mean something in their cell's lattice basis, incl. image flags
const BASIS_BOUND_PROP =
  /^(?:selective_dynamics|constraint_basis|i[xyz]|(?:periodic_?)?image(?:_?flags?)?)$/i

// Site properties in a new cell of the crystal, whose lattice vectors are `rows` in components of
// the old ones, rigidly rotated by `rotation` R if given: Cartesian 3-vectors (forces, magmoms,
// velocities) become R·v, 3x3 tensors (adp_U_cart) R·M·Rᵀ, and motion flags are converted, or
// dropped where the new axes cannot express them. Other lattice-basis ones are dropped, the rest
// (RGB colors too) copied as is.
export const site_properties_in_new_cell = (
  properties: Site[`properties`],
  rows: Matrix3x3,
  rotation?: Matrix3x3,
): Site[`properties`] => {
  const { selective_dynamics: flags, constraint_basis } = properties ?? {}
  // R's rows are the new Cartesian axes in the old frame
  const flag_rows = constraint_basis === `cartesian` ? (rotation ?? IDENTITY_3X3) : rows
  const new_flags = Array.isArray(flags) ? rebase_motion_flags(flags, flag_rows) : null
  return Object.fromEntries(
    Object.entries(properties ?? {}).flatMap(([key, value]) => {
      if (new_flags && key === `selective_dynamics`) return [[key, new_flags]]
      if (new_flags && key === `constraint_basis`) return [[key, value]]
      if (BASIS_BOUND_PROP.test(key)) return []
      if (!rotation) return [[key, value]]
      const vector = as_vec3(value)
      if (vector && !/colou?r|rgb/i.test(key)) return [[key, mul_3x3_vec3(rotation, vector)]]
      return [[key, is_finite_matrix3x3(value) ? rotate_tensor(value, rotation) : value]]
    }),
  )
}

// Bind a channel once per pass. Numeric reads reuse one scratch vector; scalar columns
// override dense vectors. Cached magnitudes already encode validity with NaN.
// Returned vectors are borrowed: consume them before the next read.
export function vector_reader(
  structure: AnyStructure,
  key: string,
  magnitudes?: Float64Array,
): ((idx: number) => Vec3 | null) | undefined {
  const columns = numeric_sites.get(structure)
  if (!columns) return (idx) => try_parse_vec3(structure.sites[idx].properties?.[key])
  const { coordinates, stride } = columns
  const column = columns.vector_keys.indexOf(key)
  const scalars = Object.hasOwn(columns.scalar_columns ?? {}, key)
    ? columns.scalar_columns?.[key]
    : undefined
  if (column === -1 && !scalars) return undefined // Advertised but not loaded.
  const vector: Vec3 = [0, 0, 0]
  if (scalars)
    return (idx) => {
      if (magnitudes ? Number.isNaN(magnitudes[idx]) : !Number.isFinite(scalars[idx]))
        return null
      vector[2] = scalars[idx]
      return vector
    }
  return (idx) => {
    if (magnitudes && Number.isNaN(magnitudes[idx])) return null
    const offset = idx * stride + vector_offset(column)
    vector[0] = coordinates[offset]
    vector[1] = coordinates[offset + 1]
    vector[2] = coordinates[offset + 2]
    return magnitudes ||
      (Number.isFinite(vector[0]) && Number.isFinite(vector[1]) && Number.isFinite(vector[2]))
      ? vector
      : null
  }
}

// Per-site magnitudes and their max for every vector key (NaN where a site has none)
export function compute_vector_magnitudes(
  structure: AnyStructure,
): DisplayMetrics[`vector_magnitudes`] {
  const count = site_count(structure)
  const vector_magnitudes: DisplayMetrics[`vector_magnitudes`] = {}
  for (const key of get_structure_vector_keys(structure)) {
    const read = vector_reader(structure, key)
    if (!read) continue
    const values = new Float64Array(count).fill(NaN)
    let max = 0
    for (let idx = 0; idx < count; idx++) {
      const vector = read(idx)
      if (!vector) continue
      const magnitude = Math.hypot(vector[0], vector[1], vector[2])
      values[idx] = magnitude
      max = Math.max(max, magnitude)
    }
    vector_magnitudes[key] = { values, max }
  }
  return vector_magnitudes
}

// Compute once in the worker; color, visibility and normalization stay viewer settings.
export const compute_display_metrics = (structure: AnyStructure): DisplayMetrics => ({
  vector_magnitudes: compute_vector_magnitudes(structure),
  characteristic_atom_spacing: characteristic_atom_spacing(structure),
})

export type VectorGeometrySettings = {
  vector_configs: Record<string, Pick<VectorLayerConfig, 'visible' | 'scale'>>
  vector_normalize: boolean
  vector_scale: number
  // Series-wide (trajectory, reaction path) max magnitude per vector key: a floor on the
  // frame's own max for visible keys, so arrow lengths and magnitude colors keep one scale.
  // 'frame' mode ignores them, fitting each frame to its own largest vector.
  vector_max_magnitudes?: Readonly<Record<string, number>>
  vector_scale_mode?: VectorScaleMode
  vector_uniform_thickness: boolean
  vector_shaft_radius: number
  vector_arrow_head_radius: number
  vector_arrow_head_length: number
}

export type VectorGeometryFilter = {
  nothing_hidden: boolean
  is_site_visible: (site_idx: number) => boolean
  vector_origin_gap: number
  get_site_radius: (site: Site, site_idx: number) => number
}

export type PreparedVectorGeometry = {
  settings: VectorGeometrySettings
  spacing: number
  max_magnitude: number
  layers: {
    key: string
    site_indices: Uint32Array<ArrayBuffer>
    placements: ArrowPlacements
  }[]
}

// Compare only geometry inputs: colors may change without rebuilding placements.
export function same_vector_geometry(
  left: VectorGeometrySettings,
  right: VectorGeometrySettings,
): boolean {
  for (const key of [
    `vector_normalize`,
    `vector_scale`,
    `vector_uniform_thickness`,
    `vector_shaft_radius`,
    `vector_arrow_head_radius`,
    `vector_arrow_head_length`,
  ] as const)
    if (!Object.is(left[key], right[key])) return false
  const [left_maxima, right_maxima] = [series_floors(left), series_floors(right)]
  for (const key of new Set([...Object.keys(left_maxima), ...Object.keys(right_maxima)]))
    if (!Object.is(left_maxima[key], right_maxima[key])) return false
  const keys = new Set([
    ...Object.keys(left.vector_configs),
    ...Object.keys(right.vector_configs),
  ])
  for (const key of keys) {
    const first = left.vector_configs[key]
    const second = right.vector_configs[key]
    if (
      (first?.visible !== false) !== (second?.visible !== false) ||
      !Object.is(first?.scale ?? 1, second?.scale ?? 1)
    )
      return false
  }
  return true
}

// The series maxima a frame's scale honors. A caller's non-finite max would make every arrow
// NaN (or zero-length for Infinity), so that key scales to its frame max instead.
const series_floors = ({
  vector_max_magnitudes,
  vector_scale_mode,
}: VectorGeometrySettings): Readonly<Record<string, number>> =>
  vector_scale_mode === `frame` || !vector_max_magnitudes
    ? {}
    : Object.fromEntries(
        Object.entries(vector_max_magnitudes).filter(([, max]) => Number.isFinite(max)),
      )

// Worker and custom viewer filters share one geometry path. Only the current site's
// vectors are scratch; placements go directly into their final f32 buffers.
export function prepare_vector_geometry(
  structure: AnyStructure,
  settings: VectorGeometrySettings,
  filter?: VectorGeometryFilter,
  spacing = characteristic_atom_spacing(structure),
): PreparedVectorGeometry {
  const {
    vector_configs,
    vector_normalize,
    vector_scale,
    vector_max_magnitudes,
    vector_scale_mode,
    vector_uniform_thickness,
    vector_shaft_radius,
    vector_arrow_head_radius,
    vector_arrow_head_length,
  } = settings
  const floors = series_floors(settings)
  const columns = numeric_sites.get(structure)
  const stride = columns?.stride ?? 0
  const count = site_count(structure)
  const nothing_hidden = filter?.nothing_hidden ?? true
  const sources = get_structure_vector_keys(structure)
    .filter((key) => vector_configs[key]?.visible !== false)
    .map((key) => {
      const cached = columns?.display_metrics?.vector_magnitudes[key]
      return {
        key,
        read: vector_reader(structure, key, cached?.values),
        cached,
        vector: [0, 0, 0] as Vec3,
        magnitude: NaN,
      }
    })
  const site_visible = (idx: number): boolean =>
    nothing_hidden
      ? Boolean(columns) || structure.sites[idx].species.length > 0
      : Boolean(filter?.is_site_visible(idx))
  const read_vector = (source: (typeof sources)[number], idx: number): boolean => {
    const vector = source.read?.(idx)
    if (!vector) return false
    source.vector = vector
    source.magnitude = source.cached ? source.cached.values[idx] : Math.hypot(...vector)
    return true
  }
  let max_magnitude = 0
  for (const source of sources) {
    max_magnitude = Math.max(max_magnitude, floors[source.key] ?? 0)
    if (source.cached && nothing_hidden) {
      max_magnitude = Math.max(max_magnitude, source.cached.max)
    } else {
      for (let idx = 0; idx < count; idx++)
        if (site_visible(idx) && read_vector(source, idx))
          max_magnitude = Math.max(max_magnitude, source.magnitude)
    }
  }
  const effective_max = vector_normalize ? 1 : max_magnitude
  const auto_scale = effective_max > 1e-10 ? (spacing * 1.8) / effective_max : 1
  const global_scale = auto_scale * vector_scale
  const uniform_size = (size: number): number =>
    vector_uniform_thickness ? resolve_arrow_size(size, spacing) : size
  const layers = sources.map((source) => {
    const defaults = vector_display_defaults(source.key)
    return {
      ...source,
      scale: global_scale * (vector_configs[source.key]?.scale ?? 1),
      site_indices: new Uint32Array(count),
      placements: create_arrow_placements(count, [
        uniform_size(vector_shaft_radius) * defaults.shaft_radius,
        uniform_size(vector_arrow_head_radius) * defaults.arrow_head_radius,
        uniform_size(vector_arrow_head_length) * defaults.arrow_head_length,
      ]),
      arrow_count: 0,
    }
  })
  const position: Vec3 = [0, 0, 0]
  const read_position = (site_idx: number): void => {
    const source = columns?.coordinates ?? structure.sites[site_idx].xyz
    const offset = columns ? site_idx * stride : 0
    position[0] = source[offset]
    position[1] = source[offset + 1]
    position[2] = source[offset + 2]
  }
  const append = (layer: (typeof layers)[number], site_idx: number): void => {
    const vector = vector_normalize ? normalize_vec(layer.vector) : layer.vector
    const magnitude = vector_normalize ? Math.hypot(...vector) : layer.magnitude
    write_arrow_placement(
      layer.placements,
      layer.arrow_count,
      position,
      vector,
      magnitude,
      layer.scale,
    )
    layer.site_indices[layer.arrow_count++] = site_idx
  }
  if (!(filter && filter.vector_origin_gap > 0 && layers.length > 1)) {
    for (const layer of layers)
      for (let site_idx = 0; site_idx < count; site_idx++) {
        if (!site_visible(site_idx) || !read_vector(layer, site_idx)) continue
        read_position(site_idx)
        append(layer, site_idx)
      }
  } else {
    const present: (typeof layers)[number][] = []
    for (let site_idx = 0; site_idx < count; site_idx++) {
      if (!site_visible(site_idx)) continue
      present.length = 0
      for (const layer of layers) if (read_vector(layer, site_idx)) present.push(layer)
      // Arrange multiple origins on a regular polygon perpendicular to the mean direction.
      const site = present.length > 1 ? get_site(structure, site_idx) : null
      let basis: [Vec3, Vec3] | undefined
      let gap_abs = 0
      if (site) {
        gap_abs = filter.vector_origin_gap * (filter.get_site_radius(site, site_idx) * 0.5)
        const mean: Vec3 = [0, 0, 0]
        for (const { vector } of present) {
          const unit = normalize_vec(vector)
          for (let axis = 0; axis < 3; axis++) mean[axis] += unit[axis]
        }
        basis = compute_in_plane_basis(normalize_vec(mean, [0, 1, 0] as Vec3))
      }
      for (let layer_idx = 0; layer_idx < present.length; layer_idx++) {
        const layer = present[layer_idx]
        if (site && basis) {
          const angle = (2 * Math.PI * layer_idx) / present.length
          const along_u = gap_abs * Math.cos(angle)
          const along_v = gap_abs * Math.sin(angle)
          for (let axis = 0; axis < 3; axis++)
            position[axis] =
              site.xyz[axis] + (basis[0][axis] * along_u + basis[1][axis] * along_v)
        } else read_position(site_idx)
        append(layer, site_idx)
      }
    }
  }
  return {
    settings: {
      vector_configs: Object.fromEntries(
        Object.entries(vector_configs).map(([key, { visible, scale }]) => [
          key,
          { visible, scale },
        ]),
      ),
      vector_normalize,
      vector_scale,
      vector_max_magnitudes,
      vector_scale_mode,
      vector_uniform_thickness,
      vector_shaft_radius,
      vector_arrow_head_radius,
      vector_arrow_head_length,
    },
    spacing,
    max_magnitude,
    layers: layers.map(({ key, site_indices, placements, arrow_count }) => {
      if (arrow_count !== count) {
        site_indices = site_indices.slice(0, arrow_count)
        placements.origins = placements.origins.slice(0, arrow_count * 3)
        placements.rotations = placements.rotations.slice(0, arrow_count * 4)
        placements.lengths = placements.lengths.slice(0, arrow_count)
        placements.count = arrow_count
      }
      return { key, site_indices, placements }
    }),
  }
}

// Priority index for ordering: bare names first in VECTOR_KEY_PREFIXES order,
// then prefixed keys in the same prefix order, alphabetically within each prefix group.
function vector_key_sort_order(key: string): [number, number, string] {
  for (const [prefix_idx, prefix] of VECTOR_KEY_PREFIXES.entries()) {
    if (key === prefix) return [prefix_idx, 0, ``]
    if (key.startsWith(`${prefix}_`)) return [prefix_idx, 1, key]
  }
  return [VECTOR_KEY_PREFIXES.length, 0, key]
}

function compare_vector_keys(left: string, right: string): number {
  const ord_l = vector_key_sort_order(left)
  const ord_r = vector_key_sort_order(right)
  return ord_l[0] - ord_r[0] || ord_l[1] - ord_r[1] || ord_l[2].localeCompare(ord_r[2])
}

// Collect the union of all vector property keys across all sites in a structure,
// preserving VECTOR_KEY_PREFIXES priority order. Memoised per structure: Structure, its
// controls and every scene pane ask for the same answer on every trajectory frame.
const vector_keys_memo = new WeakMap<AnyStructure, string[]>()
// A numeric trajectory advertises available channels separately from loaded columns, so
// turning a vector off does not remove its control or force decoding it just for discovery.
export const register_structure_vectors = (
  structure: AnyStructure,
  keys: readonly string[],
): void => {
  available_site_vector_keys.set(structure, keys)
  vector_keys_memo.delete(structure)
}
export function get_structure_vector_keys(structure: AnyStructure): string[] {
  const memo = vector_keys_memo.get(structure)
  if (memo) return memo
  const seen = new Set((available_site_vector_keys.get(structure) ?? []).filter(is_vector_key))
  const columns = numeric_sites.get(structure)
  if (columns) {
    for (const key of columns.property_keys()) if (is_vector_key(key)) seen.add(key)
  } else {
    for (const site of structure.sites) {
      const props = site.properties
      if (!props) continue
      // A key already seen skips its prefix and vector checks.
      for (const key of Object.keys(props)) {
        if (!seen.has(key) && is_vector_key(key) && try_parse_vec3(props[key])) seen.add(key)
      }
    }
  }
  // oxlint-disable-next-line eslint-plugin-unicorn/no-array-sort -- spread creates a fresh array
  const keys = [...seen].sort(compare_vector_keys)
  vector_keys_memo.set(structure, keys)
  return keys
}

export type ArrowPlacements = {
  origins: Float32Array<ArrayBuffer>
  lengths: Float32Array<ArrayBuffer>
  dimensions: [number, number, number]
  rotations: Float32Array<ArrayBuffer>
  count: number
}

export const create_arrow_placements = (
  count: number,
  dimensions: [number, number, number],
): ArrowPlacements => ({
  origins: new Float32Array(count * 3),
  lengths: new Float32Array(count),
  rotations: new Float32Array(count * 4),
  dimensions,
  count,
})

// Fill a fresh placement slot with the shared static-arrow and worker transform formula.
export function write_arrow_placement(
  placements: ArrowPlacements,
  idx: number,
  position: Vec3,
  vector: Vec3,
  magnitude: number,
  scale: number,
): void {
  const { origins, lengths, rotations } = placements
  origins[idx * 3] = position[0]
  origins[idx * 3 + 1] = position[1]
  origins[idx * 3 + 2] = position[2]
  const length = magnitude * scale
  if (!Number.isFinite(length) || length <= EPS) {
    rotations[idx * 4 + 3] = 1
    return
  }
  lengths[idx] = length // arrow_parts splits it into shaft and head at draw time
  // Quaternion.setFromUnitVectors(+Y, direction), including its antiparallel branch.
  let quat_x = vector[2] / magnitude
  let quat_z = -(vector[0] / magnitude)
  let quat_w = vector[1] / magnitude + 1
  if (quat_w < Number.EPSILON) [quat_x, quat_z, quat_w] = [0, 1, 0]
  const squared_norm = quat_x * quat_x + quat_z * quat_z + quat_w * quat_w
  const inverse = 1 / Math.sqrt(squared_norm)
  rotations[idx * 4] = quat_x * inverse
  rotations[idx * 4 + 2] = quat_z * inverse
  rotations[idx * 4 + 3] = quat_w * inverse
}
