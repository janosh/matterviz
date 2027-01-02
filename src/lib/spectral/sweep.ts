// Sweeps for ElectronicStructure: a material's electronic structure along one axis (pressure,
// strain, doping), in one or more series (phases, lineages), each an ascending list of frames.
// Frames hold the light data up front and may get their heavy data (band grids, spectra) from
// the sweep's loader on demand. Descriptors are per-frame scalars plotted against the axis: a frame's
// supplied value wins, built-in ones are computed from its data when it supplies none.
import { is_elem_symbol } from '#lib/element/helpers.ts'
import { count_atoms_in_composition } from '#lib/composition/reduce.ts'
import type { ElementSymbol } from '#lib/element/types.ts'
import { normalize_band_grid, normalize_fermi_surface } from '#lib/fermi-surface/parse.ts'
import type { BandGridData, FermiSurfaceData } from '#lib/fermi-surface/types.ts'
import {
  create_lattice_converters,
  det_3x3,
  partition_point,
  pbc_dist,
  quantile_unordered,
} from '#lib/math.ts'
import type { LatticeConverters } from '#lib/math.ts'
import type { Crystal, Pbc, Site } from '#lib/structure/index.ts'
import { get_element_counts } from '#lib/structure/density.ts'
import { merge_split_partial_sites } from '#lib/structure/partial-occupancy.ts'
import { is_image_site } from '#lib/structure/site.ts'
import { is_structure_like, structure_from_json } from '#lib/structure/parsers/json.ts'
import { is_crystal } from '#lib/structure/validation.ts'
import { JSON_KINDS } from '#lib/utils.ts'
import { is_plain_object, to_error } from 'svelte-widgets/utils'
import { extract_spin_channels, normalize_band_structure, normalize_dos } from './helpers.ts'
import { normalize_mode_values } from './mode-values.ts'
import type {
  BaseBandStructure,
  DosData,
  PhononDos,
  PhononSpectra,
  SpectraRecords,
} from './types.ts'

export interface SweepAxis {
  key: string // e.g. `pressure`
  label: string // e.g. `Pressure`
  unit?: string // e.g. `GPa`
}

export interface SweepFrame {
  value: number // position on the axis, strictly ascending within a series
  label?: string // shown instead of value + unit, e.g. `150 GPa (relaxed at 151.3)`
  structure?: Crystal
  band_data?: BandGridData // parsed: normalize_sweep and loads parse the JSON forms
  fermi_data?: FermiSurfaceData
  band_structs?: Record<string, BaseBandStructure>
  // `total` (or a single entry) is the total DOS; element symbols key element projections
  doses?: Record<string, DosData>
  phonon?: PhononSpectra // phonon bands, DOS, α²F and mode values (e.g. λ_qν)
  scalars?: Record<string, number | null> // supplied descriptor values, null: known missing
  status?: { unstable?: boolean; note?: string } // unstable frames are greyed in the plot
}

export interface SweepSeries {
  id: string
  label?: string
  frames: SweepFrame[]
}

// Computed from a frame's data when its scalars hold no value for the descriptor's key:
// volume_per_atom (Å³), min_pair_distance (Å, between the `pair`'s elements when set),
// fermi_dos (states/eV per cell, both spins, at the total DOS's E_F), fermi_dos_share
// (`element`'s fraction of fermi_dos) and fermi_band_count (bands of the band grid, or sheets
// of a meshed surface, crossing E_F)
export const COMPUTED_DESCRIPTORS = [
  `volume_per_atom`,
  `min_pair_distance`,
  `fermi_dos`,
  `fermi_dos_share`,
  `fermi_band_count`,
] as const
export type ComputedDescriptor = (typeof COMPUTED_DESCRIPTORS)[number]

export interface DescriptorSpec {
  key: string // a key of frames' scalars
  label: string
  unit?: string
  compute?: ComputedDescriptor // fills frames that supply no value
  pair?: [ElementSymbol, ElementSymbol] // min_pair_distance only
  element?: ElementSymbol // fermi_dos_share only (required there)
  range?: [string, string] // scalar keys of a lower and upper bound, drawn as error bars
  threshold?: number // drawn as a horizontal line, e.g. a stability limit
  // keys of descriptors in the same unit drawn as extra lines on this one's plot, e.g.
  // Migdal–Eliashberg Tc over an Allen–Dynes Tc band
  overlay?: string[]
}

// A frame's fields besides its value: what a loader returns
export type SweepFrameData = Omit<SweepFrame, `value`>

// Fetches a frame's heavy data (0-based index into its series) when shown or prefetched, parsed
// like a JSON frame and merged over the frame's own fields: records (scalars, status, doses,
// band_structs, phonon's) key by key, phonon's mode_values whole. `signal` aborts once the frame
// leaves the viewer's window, the sweep or loader is replaced or the viewer unmounts (pass it
// to fetch); an aborted result is ignored. Evicted or aborted frames load again, so a loader
// may be called more than once per frame.
export type SweepFrameLoader = (
  series_id: string,
  frame_idx: number,
  options: { signal: AbortSignal },
) => Promise<unknown>

export interface Sweep {
  axis: SweepAxis
  series: SweepSeries[]
  descriptors?: DescriptorSpec[]
  load_frame?: SweepFrameLoader // never in JSON: a parsed sweep carries all its data
}

// Throws on what the viewer cannot show unambiguously, naming the offending entry
export function validate_sweep(sweep: Sweep): void {
  if (!sweep.axis?.key || !sweep.axis.label)
    throw new Error(`Sweep axis needs a key and a label, got ${JSON.stringify(sweep.axis)}`)
  if (!sweep.series?.length) throw new Error(`Sweep needs at least one series`)
  const series_ids = new Set<string>()
  // The frame cache keys loads by frame object, so one object in two places would show the
  // data loaded for the first of them in the other
  const frame_owners = new Map<SweepFrame, string>()
  for (const { id, frames } of sweep.series) {
    if (series_ids.has(id)) throw new Error(`Sweep series id "${id}" is not unique`)
    series_ids.add(id)
    if (!frames.length) throw new Error(`Sweep series "${id}" has no frames`)
    for (const [idx, frame] of frames.entries()) {
      const [where, owner] = [`Sweep series "${id}" frame ${idx}`, frame_owners.get(frame)]
      if (owner !== undefined) throw new Error(`${where} reuses the frame object of ${owner}`)
      frame_owners.set(frame, `series "${id}" frame ${idx}`)
      const { value } = frame
      if (!Number.isFinite(value))
        throw new RangeError(`${where} has a non-finite value ${value}`)
      if (idx > 0 && !(value > frames[idx - 1].value)) {
        throw new Error(
          `Sweep series "${id}" values must be strictly ascending: frame ${idx} has ${value} after ${frames[idx - 1].value}`,
        )
      }
    }
  }
  const descriptors = sweep.descriptors ?? []
  // the map keeps a key's last spec, so an earlier one with the same key finds another
  const by_key = new Map(descriptors.map((spec) => [spec.key, spec]))
  for (const spec of descriptors) {
    const desc = `Descriptor "${spec.key}"`
    if (by_key.get(spec.key) !== spec)
      throw new Error(`Sweep descriptor key "${spec.key}" is not unique`)
    if ((spec.compute === `fermi_dos_share`) !== Boolean(spec.element))
      throw new Error(`${desc}: element goes with (and only with) fermi_dos_share`)
    if (spec.pair && spec.compute !== `min_pair_distance`)
      throw new Error(`${desc}: pair goes only with min_pair_distance`)
    if (spec.overlay && new Set(spec.overlay).size !== spec.overlay.length)
      throw new Error(`${desc} overlays a descriptor twice: ${spec.overlay}`)
    for (const key of spec.overlay ?? []) {
      const other = by_key.get(key)
      if (!other || key === spec.key)
        throw new Error(`${desc} overlays "${key}", no other descriptor`)
      if (other.unit !== spec.unit) {
        throw new Error(
          `${desc} (${spec.unit ?? `no unit`}) overlays "${key}" in ${other.unit ?? `no unit`}: overlays share their unit`,
        )
      }
    }
  }
}

export const format_axis_value = (axis: SweepAxis, frame: SweepFrame): string =>
  frame.label ?? `${frame.value}${axis.unit ? ` ${axis.unit}` : ``}`

// The series' frame nearest `value` (the lower one on a tie) and how far off its value is
export function nearest_frame(
  { frames }: SweepSeries,
  value: number,
): { idx: number; distance: number } {
  const upper = Math.min(
    partition_point(frames, (frame) => frame.value < value),
    frames.length - 1,
  )
  const lower = Math.max(0, upper - 1)
  const distance = (idx: number) => Math.abs(frames[idx].value - value)
  const idx = distance(lower) <= distance(upper) ? lower : upper
  return { idx, distance: distance(idx) }
}

// The series' typical step along the axis: the median gap between its consecutive frames (0 for
// a single frame). Its frame further off than this from a value does not lie at that value.
export function series_spacing({ frames }: SweepSeries): number {
  const gaps = frames.slice(1).map((frame, idx) => frame.value - frames[idx].value)
  return gaps.length ? quantile_unordered(gaps, 0.5) : 0
}

// === computed descriptors ===
export function volume_per_atom(structure: Crystal): number {
  const n_atoms = count_atoms_in_composition(get_element_counts(structure))
  if (!(n_atoms > 0))
    throw new RangeError(`Volume per atom needs a positive occupied atom count`)
  return Math.abs(det_3x3(structure.lattice.matrix)) / n_atoms
}

// Shortest non-zero periodic translation, the distance of a site to its own image (Infinity
// without periodic axes). Searched in the Gauss-reduced periodic basis the minimum-image code
// uses, where the shortest vector has coefficients in [-1, 1] (±2 is margin), however sheared
// the input cell: [[3,0,0],[9.5,0.5,0],[0,0,10]] reaches 0.707 Å = |b − 3a| this way.
const shortest_translation = (converters: LatticeConverters, pbc: Pbc): number => {
  const [vec_a, vec_b, vec_c] = converters.search_basis(pbc).lattice
  const [max_a, max_b, max_c] = pbc.map((periodic) => (periodic ? 2 : 0))
  let shortest = Infinity
  for (let shift_a = 0; shift_a <= max_a; shift_a++) {
    for (let shift_b = shift_a ? -max_b : 0; shift_b <= max_b; shift_b++) {
      // Opposite translations have the same length. Skip the origin and count each pair once.
      for (let shift_c = shift_a || shift_b ? -max_c : 1; shift_c <= max_c; shift_c++) {
        const component = (axis: number) =>
          shift_a * vec_a[axis] + shift_b * vec_b[axis] + shift_c * vec_c[axis]
        shortest = Math.min(shortest, Math.hypot(component(0), component(1), component(2)))
      }
    }
  }
  return shortest
}

// Shortest distance between two sites (or a site and its own image) under the lattice's
// periodic boundary conditions, between the pair's elements when set (e.g. [`H`, `H`]);
// undefined when the structure has no such pair
export function min_pair_distance(
  structure: Crystal,
  pair?: [ElementSymbol, ElementSymbol],
): number | undefined {
  const [elem_a, elem_b] = pair ?? []
  const {
    lattice: { matrix, pbc },
    sites: input,
  } = structure
  // Split records at one partial site are alternative occupants, never a zero-distance pair.
  const can_share_site = (site: Site) =>
    site.species.reduce((sum, { occu }) => sum + occu, 0) < 1 && !is_image_site(site)
  const sites = input.some(can_share_site)
    ? merge_split_partial_sites(input, undefined, can_share_site).map(({ site }) => site)
    : input
  const occupied = (site: Site, element?: ElementSymbol) =>
    site.species.some(
      (species) => species.occu > 0 && (!element || species.element === element),
    )
  const indices_a: number[] = []
  const indices_b: number[] = elem_a === elem_b ? indices_a : []
  for (let idx = 0; idx < sites.length; idx++) {
    const site = sites[idx]
    if (is_image_site(site)) continue
    if (occupied(site, elem_a)) indices_a.push(idx)
    if (indices_a !== indices_b && occupied(site, elem_b)) indices_b.push(idx)
  }
  if (!indices_a.length || !indices_b.length) return undefined
  const converters = create_lattice_converters(matrix)
  let self_image: number | undefined
  let shortest = Infinity
  for (const [pos_a, idx_a] of indices_a.entries()) {
    for (let pos_b = indices_a === indices_b ? pos_a : 0; pos_b < indices_b.length; pos_b++) {
      const idx_b = indices_b[pos_b]
      const dist =
        idx_a === idx_b
          ? (self_image ??= shortest_translation(converters, pbc))
          : pbc_dist(sites[idx_a].xyz, sites[idx_b].xyz, matrix, converters, pbc)
      shortest = Math.min(shortest, dist)
    }
  }
  return Number.isFinite(shortest) ? shortest : undefined
}

// Linear interpolation of an electronic DOS (both spins) at `energy`; undefined outside its
// energy range or for a phonon DOS
export function dos_at_energy(dos: DosData, energy: number): number | undefined {
  if (dos.type !== `electronic`) return undefined
  const { energies, densities, spin_down_densities } = dos
  const total = (idx: number) => densities[idx] + Math.abs(spin_down_densities?.[idx] ?? 0)
  // DOS grids may run either way (see helpers' sorted-grid smearing)
  const [first, last] = [energies[0], energies[energies.length - 1]]
  const ascending = last >= first
  if (!(energy >= Math.min(first, last) && energy <= Math.max(first, last))) return undefined
  const upper = partition_point(energies, (value) =>
    ascending ? value < energy : value > energy,
  )
  if (energies[upper] === energy || upper === 0) return total(upper)
  const frac = (energy - energies[upper - 1]) / (energies[upper] - energies[upper - 1])
  const lower_density = total(upper - 1)
  return lower_density + frac * (total(upper) - lower_density)
}

// The frame's E_F in eV: the band grid's, else its DOS's or band structure's. Sources in
// another or an unknown unit (BXSF and FRMSF name none) are skipped, not read as eV.
export function frame_fermi_energy(frame: Partial<SweepFrame>): number | undefined {
  const { band_data, fermi_data, doses = {}, band_structs = {} } = frame
  const in_ev = (source?: { energy_unit: string | null; fermi_energy: number }) =>
    source?.energy_unit === `eV` ? source.fermi_energy : undefined
  // band structures are always eV, a DOS says
  const levels = [...Object.values(doses), ...Object.values(band_structs)].map((spectrum) =>
    spectrum.type === `electronic` &&
    (!(`energy_unit` in spectrum) || spectrum.energy_unit === `eV`)
      ? spectrum.efermi
      : undefined,
  )
  return in_ev(band_data) ?? in_ev(fermi_data) ?? levels.find((level) => level !== undefined)
}

// `total`, else a lone DOS that is no element projection
const total_dos = (doses: Record<string, DosData>): DosData | undefined => {
  if (doses.total) return doses.total
  const entries = Object.entries(doses)
  const [lone] = entries.length === 1 ? entries : []
  return lone && !is_elem_symbol(lone[0]) ? lone[1] : undefined
}

// Bands of the grid whose energies span E_F, per spin channel; for a meshed surface (always at
// E_F) its distinct sheets
export function fermi_band_count(frame: Partial<SweepFrame>): number | undefined {
  const grid = frame.band_data
  if (grid) {
    const { energies, fermi_energy } = grid
    return energies
      .flat()
      .filter(
        ({ values }) =>
          values.some((energy) => energy < fermi_energy) &&
          values.some((energy) => energy > fermi_energy),
      ).length
  }
  if (frame.fermi_data) {
    const { isosurfaces } = frame.fermi_data
    const sheets = isosurfaces.map(({ band_index, spin }) => `${band_index}:${spin}`)
    return new Set(sheets).size
  }
  return undefined
}

export function compute_descriptor(
  frame: Partial<SweepFrame>,
  spec: DescriptorSpec,
): number | undefined {
  const { structure, doses } = frame
  if (spec.compute === `volume_per_atom`) return structure && volume_per_atom(structure)
  if (spec.compute === `min_pair_distance`)
    return structure && min_pair_distance(structure, spec.pair)
  if (spec.compute === `fermi_band_count`) return fermi_band_count(frame)
  const total = doses && total_dos(doses)
  // states/eV: a DOS in another or an unknown unit (from a BXSF/FRMSF grid) has no such value
  if (total?.type !== `electronic` || total.energy_unit !== `eV`) return undefined
  // the DOS's own E_F: a denser-k DOS is not evaluated at a coarse grid's
  const fermi_energy = total.efermi ?? frame_fermi_energy(frame)
  if (fermi_energy === undefined) return undefined
  const at_fermi = dos_at_energy(total, fermi_energy)
  if (spec.compute === `fermi_dos`) return at_fermi
  if (spec.compute === `fermi_dos_share`) {
    const projected = spec.element && doses?.[spec.element]
    if (projected?.type !== `electronic` || projected.energy_unit !== `eV`) return undefined
    const share = dos_at_energy(projected, fermi_energy)
    return share !== undefined && at_fermi ? share / at_fermi : undefined
  }
  return undefined
}

// The frame's value of a descriptor: its supplied scalar, else the computed one; null when the
// frame says it has none, undefined when neither is available (e.g. data not loaded yet)
export function descriptor_value(
  frame: Partial<SweepFrame>,
  spec: DescriptorSpec,
): number | null | undefined {
  const supplied = frame.scalars?.[spec.key]
  if (supplied === null) return null
  if (supplied !== undefined) return supplied
  return spec.compute ? compute_descriptor(frame, spec) : undefined
}

// The frame's point on a descriptor's line: its value and range bounds (null: none), or null
// without a value. Throws on a non-finite value or bounds that do not bracket it.
export function descriptor_point(
  frame: SweepFrame,
  spec: DescriptorSpec,
): { value: number; lower: number | null; upper: number | null } | null {
  const value = descriptor_value(frame, spec)
  if (value == null) return null
  const where = `Descriptor "${spec.key}" at ${frame.value}`
  if (!Number.isFinite(value)) throw new RangeError(`${where} has a non-finite value ${value}`)
  const [lower = null, upper = null] = (spec.range ?? []).map((key) => frame.scalars?.[key])
  for (const bound of [lower, upper]) {
    if (bound !== null && !Number.isFinite(bound)) {
      throw new RangeError(`${where} has a non-finite range bound ${bound}`)
    }
  }
  if ((lower !== null && lower > value) || (upper !== null && upper < value)) {
    throw new RangeError(`${where}: range [${lower}, ${upper}] does not bracket ${value}`)
  }
  return { value, lower, upper }
}

// The lines a trends plot draws for descriptor `key` (default: the first): its spec, then the
// descriptors it overlays (none without descriptors). Throws for a key the sweep lacks.
export function descriptor_lines(sweep: Sweep, key?: string): DescriptorSpec[] {
  const specs = sweep.descriptors ?? []
  const spec = key === undefined ? specs[0] : specs.find((other) => other.key === key)
  if (!spec && key !== undefined) {
    const keys = specs.map((other) => other.key).join(`, `)
    throw new Error(`descriptor "${key}" is not a descriptor of the sweep (${keys})`)
  }
  const overlaid = (other_key: string) => specs.filter((other) => other.key === other_key)
  return spec ? [spec, ...(spec.overlay ?? []).flatMap(overlaid)] : []
}

// === JSON input (dropped files, notebook widgets) and loaded frame data ===
const fail = (path: string, problem: string): never => {
  throw new Error(`Invalid sweep at ${path}: ${problem}`)
}

// A field's test and what it must be, for the error
type FieldCheck = readonly [is_valid: (value: unknown) => boolean, expected: string]
type FieldChecks<T> = { [key in keyof T]-?: FieldCheck }
const is_string = (value: unknown): value is string => typeof value === `string`
const is_symbol = (value: unknown): boolean => is_string(value) && is_elem_symbol(value)
const is_pair_of =
  (is_item: (item: unknown) => boolean) =>
  (value: unknown): boolean =>
    Array.isArray(value) && value.length === 2 && value.every(is_item)
const { string: STRING, object: OBJECT, array: ARRAY } = JSON_KINDS

// raw as a T: an object of only T's fields (failing on others, e.g. a typo like `units` for
// `unit`), each absent (unless required) or passing its check
function parse_fields<T extends object>(
  raw: unknown,
  path: string,
  checks: FieldChecks<T>,
  required: (keyof T)[] = [],
): T {
  if (!is_plain_object(raw)) return fail(path, `must be an object`)
  const unknown_key = Object.keys(raw).find((key) => !Object.hasOwn(checks, key))
  if (unknown_key !== undefined) fail(`${path}.${unknown_key}`, `unknown field`)
  for (const [key, [is_valid, expected]] of Object.entries<FieldCheck>(checks)) {
    const value = raw[key]
    if (value === undefined ? required.some((name) => name === key) : !is_valid(value)) {
      fail(`${path}.${key}`, `must be ${expected}, got ${JSON.stringify(value)?.slice(0, 80)}`)
    }
  }
  return raw as T
}

type RawRecords<Keys extends PropertyKey> = Partial<Record<Keys, Record<string, unknown>>>
type RawFrameData = { label?: string } & RawRecords<Exclude<keyof SweepFrameData, `label`>>
// oxfmt-ignore
const FRAME_FIELDS: FieldChecks<RawFrameData> = {
  label: STRING, structure: OBJECT, band_data: OBJECT, fermi_data: OBJECT, band_structs: OBJECT,
  doses: OBJECT, phonon: OBJECT, scalars: OBJECT, status: OBJECT,
}
const STATUS_FIELDS: FieldChecks<NonNullable<SweepFrame[`status`]>> = {
  unstable: JSON_KINDS.boolean,
  note: STRING,
}
// oxfmt-ignore
const PHONON_FIELDS: FieldChecks<RawRecords<keyof PhononSpectra>> = {
  band_structs: OBJECT, doses: OBJECT, a2f: OBJECT, mode_values: OBJECT,
}

// A record whose entries (under `path`) parse to data of `type`
function typed_record<Value extends { type: string }, Typed extends Value = Value>(
  data: Record<string, unknown> | undefined,
  path: string,
  normalize: (item: unknown) => Value | null,
  type: Typed[`type`],
): Record<string, Typed> | undefined {
  if (!data) return undefined
  const is_typed = (parsed: Value): parsed is Typed => parsed.type === type
  return Object.fromEntries(
    Object.entries(data).map(([name, item]) => {
      const parsed = normalize(item) ?? fail(`${path}.${name}`, `unrecognized data`)
      if (is_typed(parsed)) return [name, parsed]
      return fail(`${path}.${name}`, `must be ${type} data, got ${parsed.type}`)
    }),
  )
}

// Band structures and DOS all of `type`: plotted in the other's panes, energies would read as
// frequencies or the reverse
function normalize_spectra(
  raw: RawRecords<keyof SpectraRecords>,
  path: string,
  type: `electronic` | `phonon`,
): SpectraRecords {
  const band_structs = typed_record(
    raw.band_structs,
    `${path}.band_structs`,
    normalize_band_structure,
    type,
  )
  const doses = typed_record(raw.doses, `${path}.doses`, normalize_dos, type)
  return { ...(band_structs && { band_structs }), ...(doses && { doses }) }
}

// α²F(ω) is dimensionless: its frequencies convert to THz like a DOS's, its values stay
const normalize_a2f = (raw: unknown): DosData | null => {
  const dos = normalize_dos(raw)
  const values = is_plain_object(raw) && extract_spin_channels<number[]>(raw.densities)?.up
  return dos && values ? { ...dos, densities: values } : dos
}

// A frame's fields besides its value (a loader's result, or a JSON frame's rest), parsed like
// single files: throws naming the field (under `path`) that is wrong or unknown
export function normalize_frame_data(raw: unknown, path: string): SweepFrameData {
  const { label, structure, band_data, fermi_data, phonon, scalars, status, ...spectra } =
    parse_fields(raw, path, FRAME_FIELDS)
  const frame: SweepFrameData = {
    ...(label !== undefined && { label }),
    ...normalize_spectra(spectra, path, `electronic`),
  }
  if (structure) {
    const parsed = is_structure_like(structure) ? structure_from_json(structure) : undefined
    if (!is_crystal(parsed)) return fail(`${path}.structure`, `needs a periodic structure`)
    frame.structure = parsed
  }
  // the grid and surface parsers name the field that is wrong; prefix where in the sweep
  const parse = <Value>(key: string, normalize: () => Value): Value => {
    try {
      return normalize()
    } catch (error) {
      return fail(`${path}.${key}`, to_error(error).message)
    }
  }
  if (band_data) frame.band_data = parse(`band_data`, () => normalize_band_grid(band_data))
  if (fermi_data) {
    frame.fermi_data = parse(`fermi_data`, () => normalize_fermi_surface(fermi_data))
  }
  if (phonon) {
    const phonon_path = `${path}.phonon`
    const { a2f, mode_values, ...records } = parse_fields(phonon, phonon_path, PHONON_FIELDS)
    const a2f_doses = typed_record<DosData, PhononDos>(
      a2f,
      `${phonon_path}.a2f`,
      normalize_a2f,
      `phonon`,
    )
    frame.phonon = {
      ...normalize_spectra(records, phonon_path, `phonon`),
      ...(a2f_doses && { a2f: a2f_doses }),
      ...(mode_values && {
        mode_values: parse(`phonon.mode_values`, () => normalize_mode_values(mode_values)),
      }),
    }
  }
  if (scalars) {
    frame.scalars = Object.fromEntries(
      Object.entries(scalars).map(([key, scalar]) =>
        scalar === null || typeof scalar === `number`
          ? [key, scalar]
          : fail(`${path}.scalars.${key}`, `must be a number or null`),
      ),
    )
  }
  if (status) frame.status = parse_fields(status, `${path}.status`, STATUS_FIELDS)
  return frame
}

function normalize_frame(raw: unknown, path: string): SweepFrame {
  if (!is_plain_object(raw)) return fail(path, `frame must be an object`)
  const { value, ...data } = raw
  if (typeof value !== `number`) return fail(path, `value must be a number`)
  return { value, ...normalize_frame_data(data, path) }
}

const DESCRIPTOR_FIELDS: FieldChecks<DescriptorSpec> = {
  key: STRING,
  label: STRING,
  unit: STRING,
  compute: [
    (value) => COMPUTED_DESCRIPTORS.some((name) => name === value),
    `one of ${COMPUTED_DESCRIPTORS.join(`, `)}`,
  ],
  pair: [is_pair_of(is_symbol), `two element symbols`],
  element: [is_symbol, `an element symbol`],
  range: [is_pair_of(is_string), `two scalar keys`],
  threshold: JSON_KINDS.number,
  overlay: [(value) => Array.isArray(value) && value.every(is_string), `descriptor keys`],
}

type RawSweep = { axis: unknown; series: unknown[]; descriptors?: unknown[] }
const ROOT_FIELDS: FieldChecks<RawSweep> = { axis: OBJECT, series: ARRAY, descriptors: ARRAY }
const AXIS_FIELDS: FieldChecks<SweepAxis> = { key: STRING, label: STRING, unit: STRING }
type RawSeries = Omit<SweepSeries, `frames`> & { frames: unknown[] }
const SERIES_FIELDS: FieldChecks<RawSeries> = { id: STRING, label: STRING, frames: ARRAY }

// Whether parsed JSON looks like a sweep (an axis and a series list), so a dropped JSON file
// is treated as one
export const is_sweep_like = (raw: unknown): boolean =>
  is_plain_object(raw) && is_plain_object(raw.axis) && Array.isArray(raw.series)

// A sweep from parsed JSON: structures, band grids, meshed surfaces, band structures and DOS
// in their JSON forms are normalized like single files. Throws naming the offending path.
export function normalize_sweep(raw: unknown): Sweep {
  const root = parse_fields(raw, `root`, ROOT_FIELDS, [`axis`, `series`])
  const sweep: Sweep = {
    axis: parse_fields(root.axis, `axis`, AXIS_FIELDS, [`key`, `label`]),
    series: root.series.map((entry, series_idx) => {
      const path = `series[${series_idx}]`
      const { frames, ...rest } = parse_fields(entry, path, SERIES_FIELDS, [`id`, `frames`])
      const parsed = frames.map((frame, idx) =>
        normalize_frame(frame, `${path}.frames[${idx}]`),
      )
      return { ...rest, frames: parsed }
    }),
  }
  if (root.descriptors) {
    sweep.descriptors = root.descriptors.map((spec, idx) =>
      parse_fields(spec, `descriptors[${idx}]`, DESCRIPTOR_FIELDS, [`key`, `label`]),
    )
  }
  validate_sweep(sweep)
  return sweep
}
