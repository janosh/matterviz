// moyo bridge: the one place a structure is handed to moyo's analyze_cell (the WASM build, or
// a host backend running moyo natively), plus thin wrappers over its space-group database.
import { display_idx } from '#lib/labels.ts'
import { element_from_atomic_number, symbol_to_atomic_number } from '#lib/element/helpers.ts'
import * as math from '#lib/math.ts'
import { DEFAULTS } from '#lib/settings.ts'
import type { AnyStructure, Crystal, Site } from '#lib/structure/index.ts'
import { merge_split_partial_sites } from '#lib/structure/partial-occupancy.ts'
import { wrap_to_unit_cell } from '#lib/structure/pbc.ts'
import { make_site, species_key } from '#lib/structure/site.ts'
import { can_create_worker, create_worker_client } from 'svelte-widgets/worker-client'
import { is_identity } from './symmetry-elements.ts'
import type {
  InitInput,
  MoyoCell,
  MoyoDataset,
  MoyoHallSymbolEntry,
  MoyoWyckoffPosition,
} from '@spglib/moyo-wasm'
import init, {
  analyze_cell,
  hall_symbol_entries_from_number,
  wyckoff_positions,
} from '@spglib/moyo-wasm'

export type SymmetrySettings = { symprec: number; algo: `Moyo` | `Spglib` }
export const default_sym_settings = {
  symprec: DEFAULTS.symmetry.symprec,
  algo: DEFAULTS.symmetry.algo,
} as const satisfies SymmetrySettings

// moyo's per-site arrays (wyckoffs, orbits, site_symmetry_symbols) index the merged input
// cell that was fed to analyze_cell, not std_cell. The dataset therefore carries a snapshot of
// that cell (lattice rows, fractional positions: later in-place edits of the structure do not
// reach it) plus the map from each of its sites back to the original structure's site indices
// (one input site -> many originals for merged disordered sites).
export type SymmetryDataset = MoyoDataset & {
  input_cell: Pick<MoyoCell, `positions` | `numbers`> & { lattice: math.Matrix3x3 }
  orig_site_indices_by_input_idx: number[][]
  // species_key of each original site at analysis, so a later species swap is caught
  site_species_keys: string[]
}

// A host that runs moyo itself (e.g. a desktop shell with moyo compiled in) instead of the
// WASM build. Both functions return moyo-wasm's own JSON shapes, so everything downstream of
// analyze_structure_symmetry is unchanged; a host can then drop @spglib/moyo-wasm entirely.
export interface SymmetryBackend {
  analyze_cell: (
    cell: MoyoCell,
    symprec: number,
    setting: `Standard` | `Spglib`,
  ) => Promise<MoyoDataset>
  // Settings of the ITA space group `number` and each setting's Wyckoff positions, keyed by
  // Hall number (moyo-wasm's hall_symbol_entries_from_number and wyckoff_positions).
  space_group_database: (number: number) => Promise<SpaceGroupDatabase>
}
export type SpaceGroupDatabase = {
  settings: MoyoHallSymbolEntry[]
  wyckoff_positions: Record<number, MoyoWyckoffPosition[]>
}

let symmetry_backend: SymmetryBackend | null = null
// Database answers of a backend or the moyo worker, fetched with each analysis so the
// synchronous lookups below (read inside $derived) serve them without this thread's WASM
const db_settings = new Map<number, MoyoHallSymbolEntry[]>()
const db_wyckoffs = new Map<number, MoyoWyckoffPosition[]>()

// Register before the first analysis; null restores the WASM build.
export function set_symmetry_backend(backend: SymmetryBackend | null): void {
  symmetry_backend = backend
  db_settings.clear()
  db_wyckoffs.clear()
}

// Memoized so concurrent first callers share one instantiation; a failed attempt is
// forgotten so the next call can retry (e.g. after a transient fetch error).
let init_promise: Promise<unknown> | null = null
let wasm_ready = false
// Where hosts serving the WASM elsewhere (the VS Code webview) keep it. Registering it fetches
// nothing: the first analysis does, and a retry after a failed fetch reuses it.
let registered_source: InitInput | undefined
export const set_moyo_wasm_source = (source: InitInput): void => {
  registered_source = source
}
export function ensure_moyo_wasm_ready(source?: InitInput): Promise<void> {
  if (symmetry_backend) return Promise.resolve()
  // a source given here is where this host serves the WASM, as if registered
  if (source !== undefined) registered_source = source
  // wasm-bindgen resolves the default .wasm relative to its glue module
  const module_or_path = registered_source
  init_promise ??= init(module_or_path === undefined ? undefined : { module_or_path })
    .then(() => {
      wasm_ready = true
    })
    .catch((err: unknown) => {
      init_promise = null
      throw err
    })
  return init_promise.then(() => undefined)
}

// What the moyo worker needs besides the cell
export type MoyoWorkerOptions = { symprec: number; setting: `Standard` | `Spglib` }

// moyo's analyze_cell in a Web Worker (a 47k-site supercell held the main thread for 16-19 s),
// which also returns the space group's database, so this thread never loads the WASM. The
// worker loads it from its default location, so a host serving it elsewhere (the VS Code
// webview, whose workers fetch nothing, or a relative URL the worker would resolve against
// itself) runs here, as does any host without Worker, once ensure_moyo_wasm_ready is done.
export type MoyoWorkerResult = { dataset: MoyoDataset; database?: SpaceGroupDatabase }
const analyze_cell_async = create_worker_client<
  { cell: MoyoCell },
  MoyoWorkerOptions,
  MoyoWorkerResult
>({
  label: `Symmetry`,
  create_worker: () =>
    new Worker(new URL(`./moyo-worker.js`, import.meta.url), { type: `module` }),
  compute_sync: ({ cell }, options) => {
    if (!options) throw new Error(`moyo analysis needs symprec and setting`)
    return { dataset: analyze_cell(JSON.stringify(cell), options.symprec, options.setting) }
  },
  // Plain copies: positions are the sites' own abc arrays, $state proxies in a viewer
  build_payload: ({ cell: { lattice, positions, numbers } }) => ({
    cell: {
      lattice: { basis: [...lattice.basis] },
      positions: positions.map(([coord_a, coord_b, coord_c]) => [coord_a, coord_b, coord_c]),
      numbers: [...numbers],
    },
  }),
  requires_main_thread: () => registered_source !== undefined,
})

const OCCUPANCY_EPS = 1e-8

// Atomic number of the majority species (ties resolve alphabetically) of a site
function site_atomic_number(site: Site, site_idx: number): number {
  const occupancy_by_element = new Map<string, number>()
  for (const { element, occu } of site.species) {
    if (occu <= OCCUPANCY_EPS) continue
    occupancy_by_element.set(element, (occupancy_by_element.get(element) ?? 0) + occu)
  }
  let selected: string | undefined = site.species[0]?.element
  let best_occupancy = -Infinity
  for (const [element, occupancy] of occupancy_by_element) {
    if (
      occupancy > best_occupancy ||
      (occupancy === best_occupancy && element.localeCompare(selected ?? ``) < 0)
    ) {
      selected = element
      best_occupancy = occupancy
    }
  }
  const atomic_number = symbol_to_atomic_number(selected)
  if (atomic_number === undefined) {
    throw new Error(`Unknown element at site ${display_idx(site_idx)}: ${selected}`)
  }
  return atomic_number
}

// moyo compares sites only by their integer labels. Fully occupied single-element sites with no
// oxidation state keep their atomic number; every other distinct composition gets its own label
// above the element range (as moyopy's MoyoAdapter does), so a Cu0.5Au0.5 site is never mapped
// onto a pure Cu site, nor Fe2+ onto Fe3+ (like pymatgen), nor D onto H, and no symmetry beyond
// the crystal's own is found.
const DISORDER_LABEL_BASE = 1000
function moyo_site_labels(sites: Site[], numbers: number[]): number[] {
  const label_by_composition = new Map<string, number>()
  return sites.map((site, site_idx) => {
    const species = site.species.filter(({ occu }) => occu > OCCUPANCY_EPS)
    const [first] = species
    if (
      species.length === 1 &&
      first.occu.toFixed(8) === `1.00000000` && // full as the CIF writes it, not 0.99999999
      first.oxidation_state === undefined &&
      !first.isotope
    )
      return numbers[site_idx]
    const composition = species
      .map(
        ({ element, isotope, occu, oxidation_state }) =>
          `${isotope ?? element}${oxidation_state ?? ``}:${occu.toFixed(8)}`, // the CIF writer's precision
      )
      .toSorted()
      .join(` `)
    let label = label_by_composition.get(composition)
    if (label === undefined) {
      label = DISORDER_LABEL_BASE + label_by_composition.size
      label_by_composition.set(composition, label)
    }
    return label
  })
}

export async function analyze_structure_symmetry(
  structure: AnyStructure,
  settings: Partial<SymmetrySettings> = {},
  // drops a queued or running worker analysis (a superseded or unmounted viewer's)
  signal?: AbortSignal,
): Promise<SymmetryDataset> {
  if (!(`lattice` in structure) || !structure.sites.length) {
    throw new Error(`Symmetry analysis requires a periodic structure with at least one site`)
  }
  // Snapshot every input before the first await: a structure edited while the analysis runs
  // must not pair the ops found for the old cell with its new lattice or species
  const lattice = structure.lattice.matrix.map((row) => [...row]) as math.Matrix3x3
  const site_species_keys = structure.sites.map(({ species }) => species_key(species))
  const merged = merge_split_partial_sites(structure.sites)
  const positions = merged.map(({ site }): math.Vec3 => [...site.abc])
  const numbers = merged.map(({ site, site_idx }) => site_atomic_number(site, site_idx))
  const labels = moyo_site_labels(
    merged.map(({ site }) => site),
    numbers,
  )
  // nalgebra Matrix3 deserializes as a flat list in COLUMN-MAJOR of the internal basis B;
  // internal B = transpose(row-basis RB), so column-major(B) == row-major(RB): supply the
  // pymatgen-style lattice.matrix (rows = lattice vectors) flattened as is
  const cell: MoyoCell = {
    lattice: { basis: lattice.flat() as MoyoCell[`lattice`][`basis`] },
    positions,
    numbers: labels,
  }
  const { symprec, algo } = { ...default_sym_settings, ...settings }
  const setting = algo === `Moyo` ? `Standard` : algo
  const backend = symmetry_backend
  // this thread needs the WASM only to analyze here itself
  if (!backend && (registered_source !== undefined || !can_create_worker()))
    await ensure_moyo_wasm_ready()
  const { dataset: sym_data, database } = backend
    ? { dataset: await backend.analyze_cell(cell, symprec, setting) }
    : await analyze_cell_async({ cell }, { symprec, setting }, { signal })
  const db =
    database ??
    (backend && !db_settings.has(sym_data.number)
      ? await backend.space_group_database(sym_data.number)
      : undefined)
  if (db) {
    db_settings.set(sym_data.number, db.settings)
    for (const [hall_number, wyckoffs] of Object.entries(db.wyckoff_positions))
      db_wyckoffs.set(Number(hall_number), wyckoffs)
  }
  // Standardized cells come back with moyo's labels; display them by majority element
  const number_by_label = new Map(labels.map((label, idx) => [label, numbers[idx]]))
  const to_numbers = (std_cell: MoyoCell): MoyoCell => ({
    ...std_cell,
    numbers: std_cell.numbers.map((label) => {
      const number = number_by_label.get(label)
      if (number === undefined) throw new Error(`moyo returned unknown site label ${label}`)
      return number
    }),
  })
  return {
    ...sym_data,
    std_cell: to_numbers(sym_data.std_cell),
    prim_std_cell: to_numbers(sym_data.prim_std_cell),
    input_cell: { lattice, positions, numbers },
    orig_site_indices_by_input_idx: merged.map(
      ({ source_site_indices }) => source_site_indices,
    ),
    site_species_keys,
  }
}

// Operations split into pure translations, translation-free rotations and the rest. Moyo's
// translations carry the noise of the input positions (up to symprec), so the zero test allows
// 0.005 of a cell edge: above that noise unless symprec is loose (0.02 Å for a 4 Å edge), below
// a lattice translation of a 100x supercell.
export function count_symmetry_op_kinds(
  operations: MoyoDataset[`operations`],
): Record<`translations` | `rotations` | `roto_translations`, number> {
  const counts = { translations: 0, rotations: 0, roto_translations: 0 }
  for (const { rotation, translation } of operations) {
    const has_translation = translation.some(
      (coord) => Math.abs(coord - Math.round(coord)) > 5e-3,
    )
    if (!has_translation) counts.rotations++
    else if (is_identity(math.mat3x3_from_flat_col_major(rotation))) counts.translations++
    else counts.roto_translations++
  }
  return counts
}

// Distinct rotation parts W of space-group operations as row-major matrices in the fractional
// basis of the analyzed (input) cell, x' = W·x + w: the crystal's point group in that basis.
// Supercell inputs repeat each W once per lattice translation, hence the dedupe.
export function point_group_rotations(
  operations: MoyoDataset[`operations`],
): math.Matrix3x3[] {
  const by_key = new Map<string, math.Matrix3x3>()
  for (const { rotation } of operations)
    by_key.set(rotation.join(`,`), math.mat3x3_from_flat_col_major(rotation))
  return [...by_key.values()]
}

// Whether `value` is an integer in [min, max]. The WASM entry points below take a u32/i32 and
// panic (not throw) on a fractional, negative or NaN number, which SymmetryStats would hit
// inside a $derived from a malformed public `sym_data` prop, so every number is range-checked
// here first and the lookups return [] instead.
const is_int_in_range = (value: number, min: number, max: number): boolean =>
  Number.isInteger(value) && value >= min && value <= max

// All Wyckoff positions of the space-group setting given by hall_number (1-530), ordered
// general-position-first. Returns [] for a hall number outside that range, and before the WASM
// module is initialized (SSR, component tests, analyses run in the worker or a host backend) for
// a space group no analysis has returned yet — callers treat the database as an optional
// enrichment, never a hard requirement. Anything moyo itself throws propagates.
export const spacegroup_wyckoff_positions = (hall_number: number): MoyoWyckoffPosition[] => {
  if (!is_int_in_range(hall_number, 1, 530)) return []
  const known = db_wyckoffs.get(hall_number)
  return known ?? (wasm_ready && !symmetry_backend ? wyckoff_positions(hall_number) : [])
}

// All Hall-symbol entries (settings) of the ITA space group `spacegroup_number` (1-230),
// ordered by Hall number. Returns [] in the same cases as spacegroup_wyckoff_positions.
export const spacegroup_settings = (spacegroup_number: number): MoyoHallSymbolEntry[] => {
  if (!is_int_in_range(spacegroup_number, 1, 230)) return []
  const known = db_settings.get(spacegroup_number)
  return (
    known ??
    (wasm_ready && !symmetry_backend ? hall_symbol_entries_from_number(spacegroup_number) : [])
  )
}

export type CellType = `original` | `conventional` | `primitive`

// The structure in the requested cell (moyo's std_cell or prim_std_cell). Unchanged for
// `original` and while no symmetry data is available yet. Persisted settings are validated in
// #lib/settings/viewer-state, so any other cell_type reaching here is a caller bug. moyo-wasm
// serializes the output basis like the input one: row-major, each row a lattice vector.
// `bonds` are dropped: site indices change under any cell transform, so stale bond indices
// would mis-render. Species, labels and site properties carry over from each new site's input
// site (see carry_site_data). `charge` is per cell, so it scales by the new cell's site count
// relative to the analyzed input cell's, which counts merged split-partial sites once as moyo's
// cells do: an exact rational ratio, where the volume ratio carried float noise into the
// integer charge bond-order perception looks up.
export const transform_cell = (
  structure: Crystal,
  cell_type: CellType,
  sym_data: SymmetryDataset | null,
): Crystal => {
  if (!sym_data || cell_type === `original`) return structure
  const cell = { conventional: sym_data.std_cell, primitive: sym_data.prim_std_cell }[
    cell_type
  ]
  if (!cell) throw new Error(`Unknown cell_type "${cell_type}"`)
  const matrix = math.mat3x3_from_flat_row_major([...cell.lattice.basis])
  const frac_to_cart = math.create_frac_to_cart(matrix)
  const sites = cell.positions.map((abc, idx) => {
    const element = element_from_atomic_number(cell.numbers[idx])
    if (!element) throw new Error(`Unknown atomic number: ${cell.numbers[idx]}`)
    // moyo may return coordinates outside [0, 1)
    const wrapped_abc = wrap_to_unit_cell(abc)
    return make_site(element, wrapped_abc, frac_to_cart(wrapped_abc), element)
  })
  const [linear, shift] =
    cell_type === `conventional`
      ? [sym_data.std_linear, sym_data.std_origin_shift]
      : [sym_data.prim_std_linear, sym_data.prim_std_origin_shift]
  carry_site_data(structure, sites, linear, shift, sym_data.std_rotation_matrix)
  const { charge, id, lattice, properties: all_properties } = structure
  const { bonds: _bonds, ...properties } = all_properties ?? {}
  const n_input = sym_data.input_cell.positions.length
  return {
    lattice: { matrix, pbc: lattice.pbc, ...math.compute_lattice_params(matrix) },
    sites,
    charge: charge && (charge * cell.positions.length) / n_input,
    id,
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
  }
}

// Properties that only mean something in the input cell's lattice basis, incl. image flags
const BASIS_BOUND_PROP =
  /^(?:selective_dynamics|constraint_basis|i[xyz]|(?:periodic_?)?image(?:_?flags?)?)$/i
const is_numeric_vec3 = (value: unknown): value is math.Vec3 =>
  Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)

// [index, distance in Å] of the structure's site nearest a fractional position (minimum image,
// the lowest index on a tie). Sites are bucketed by fractional cell in bins at least `max_dist`
// wide, so one within `max_dist` lies in the 27 buckets around the query (a full scan per query
// took 7 s for 8k sites). Only a query with no site that close scans them all.
function create_nearest_site_finder(structure: Crystal, max_dist: number) {
  const { matrix } = structure.lattice
  const [[m00, m01, m02], [m10, m11, m12], [m20, m21, m22]] = matrix
  const site_abc = structure.sites.map((site) => site.abc)
  const max_bins = Math.ceil(Math.cbrt(site_abc.length)) // about a site per bucket
  const [n_a, n_b, n_c] = math.cell_heights(matrix).map((height) => {
    const n_fit = Number.isFinite(height) ? Math.floor(height / max_dist) : 1
    return Math.max(1, Math.min(max_bins, n_fit))
  })
  const bin_of = (coord: number, n_bins: number): number =>
    Math.min(n_bins - 1, Math.floor((coord - Math.floor(coord)) * n_bins))
  // the bins around `bin`, deduped on an axis of fewer than three
  const neighbour_bins = (bin: number, n_bins: number): number[] =>
    n_bins >= 3
      ? [(bin + n_bins - 1) % n_bins, bin, (bin + 1) % n_bins]
      : [...Array(n_bins).keys()]
  const buckets: number[][] = Array.from({ length: n_a * n_b * n_c }, () => [])
  // a non-finite position has NaN bins, so lies in no bucket and is near nothing
  for (const [idx, [site_a, site_b, site_c]] of site_abc.entries())
    buckets[
      (bin_of(site_a, n_a) * n_b + bin_of(site_b, n_b)) * n_c + bin_of(site_c, n_c)
    ]?.push(idx)
  let [query_a, query_b, query_c] = [0, 0, 0]
  let [best_idx, best_dist] = [-1, Infinity]
  const visit = (idx: number) => {
    const abc = site_abc[idx]
    let [delta_a, delta_b, delta_c] = [abc[0] - query_a, abc[1] - query_b, abc[2] - query_c]
    delta_a -= Math.round(delta_a)
    delta_b -= Math.round(delta_b)
    delta_c -= Math.round(delta_c)
    // Cartesian delta = latticeᵀ · fractional delta
    const dist = Math.hypot(
      m00 * delta_a + m10 * delta_b + m20 * delta_c,
      m01 * delta_a + m11 * delta_b + m21 * delta_c,
      m02 * delta_a + m12 * delta_b + m22 * delta_c,
    )
    if (dist < best_dist || (dist === best_dist && idx < best_idx))
      [best_idx, best_dist] = [idx, dist]
  }
  return (abc: math.Vec3): [number, number] => {
    ;[query_a, query_b, query_c] = abc
    ;[best_idx, best_dist] = [-1, Infinity]
    for (const bin_a of neighbour_bins(bin_of(query_a, n_a), n_a))
      for (const bin_b of neighbour_bins(bin_of(query_b, n_b), n_b))
        for (const bin_c of neighbour_bins(bin_of(query_c, n_c), n_c))
          for (const idx of buckets[(bin_a * n_b + bin_b) * n_c + bin_c] ?? []) visit(idx)
    if (best_dist > max_dist) for (let idx = 0; idx < site_abc.length; idx++) visit(idx)
    return [best_idx, best_dist]
  }
}

// Copy each transformed site's species, label and properties from its input site (split partial
// sites merged, as moyo saw them): x_input = P·x_new + p (moyo's linear P and origin shift p),
// matched to the nearest input site under PBC. moyo's refined cell is rigidly rotated by R
// (std_rotation_matrix, shared by the primitive cell), so Cartesian 3-vectors (forces, magmoms,
// velocities) become R·v and 3x3 tensors (adp_U_cart) R·M·Rᵀ. Lattice-basis properties
// (selective_dynamics) are dropped, the rest (RGB colors too) copied as-is.
function carry_site_data(
  structure: Crystal,
  sites: Site[],
  linear_flat: readonly number[],
  origin_shift: readonly number[],
  rotation_flat: readonly number[],
): void {
  const input_sites = merge_split_partial_sites(structure.sites)
  const input_from_new = math.mat3x3_from_flat_col_major(linear_flat)
  const rotation = math.mat3x3_from_flat_col_major(rotation_flat)
  const rotation_t = math.transpose_3x3(rotation)
  const max_dist = 0.5 // Å, far beyond moyo's refinement shifts, far below interatomic spacing
  const nearest_input_site = create_nearest_site_finder(
    { ...structure, sites: input_sites.map(({ site }) => site) },
    max_dist,
  )
  for (const site of sites) {
    const input_abc = math.add(math.mul_3x3_vec3(input_from_new, site.abc), [
      ...origin_shift,
    ] as math.Vec3)
    const [best_idx, best_dist] = nearest_input_site(input_abc)
    if (best_dist > max_dist)
      throw new Error(
        `No input site within ${max_dist} Å of transformed site ${site.label} at ` +
          `[${site.abc.join(`, `)}] (nearest ${best_dist.toFixed(3)} Å)`,
      )
    const { site: source, source_site_indices } = input_sites[best_idx]
    const { species, label, properties } = source
    // A tensor on just the first split site cannot describe the whole merged site.
    if (source_site_indices.length > 1 || source.provenance?.merged_split)
      site.provenance = { merged_split: true }
    site.species = species.map((spec) => ({ ...spec }))
    site.label = label
    for (const [key, value] of Object.entries(properties ?? {})) {
      if (BASIS_BOUND_PROP.test(key)) continue
      site.properties[key] =
        is_numeric_vec3(value) && !/colou?r|rgb/i.test(key)
          ? math.mul_3x3_vec3(rotation, value)
          : math.is_finite_matrix3x3(value)
            ? math.dot(math.dot(rotation, value), rotation_t)
            : value
    }
  }
}
