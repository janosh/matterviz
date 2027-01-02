import { display_idx } from '#lib/labels.ts'
import { wrap_frac_coord, type Pbc } from '#lib/structure/pbc.ts'
import { type Matrix3x3, type Vec3, same_values } from '#lib/math.ts'
import { cart_to_frac_with_fallback, make_lattice } from '#lib/structure/parsers/shared.ts'
import type { AnyStructure, LatticeType, Site } from '#lib/structure/index.ts'
import {
  is_vector_key,
  register_structure_vectors,
  try_parse_vec3,
} from '#lib/structure/vectors.ts'
import { element_from_atomic_number, symbol_to_atomic_number } from '#lib/element/helpers.ts'
import {
  make_site,
  snapshot_topologies,
  NumericSites,
  numeric_sites,
  site_stride,
  vector_offset,
  write_site_properties,
} from '#lib/structure/site.ts'
import type { TrajectoryFrame } from './index.ts'
import type { WarnFn } from './parse/shared.ts'

const SITE_FIELDS = new Set([`xyz`, `abc`, `species`, `label`, `properties`])
// Select from each frame's dense channels; a channel may be absent in individual frames.
// Omit vectors to read all channels; [] requests coordinates without vector payloads.
// precision 'display': a frame shown in motion (playback), which a remote host may send
// rounded to 16 bits per coordinate (see frame_to_wire); local reads are always exact
export type FrameChannels = { vectors?: readonly string[]; precision?: `display` }
const SPECIES_FIELDS = new Set([`element`, `occu`])
const has_exact_fields = (record: object, fields: ReadonlySet<string>): boolean => {
  const keys = Object.keys(record)
  return keys.length === fields.size && keys.every((key) => fields.has(key))
}

// Transfer coordinates and dense vector properties in one buffer instead of cloning
// millions of small arrays. Sparse/mixed properties and other metadata stay in the packet.
// Read via TrajectoryRun.read_frame(); materialize_frame() turns one into an editable TrajectoryFrame.
export type NumericFrame = {
  // step, time and per-frame metadata
  header: Omit<TrajectoryFrame, 'structure'>
  structure: Omit<AnyStructure, 'sites'> & { lattice?: LatticeType }
  // Standard ordered MD sites need only atomic numbers; preserve arbitrary site metadata
  // in records for every other structure, including viewer-generated site provenance.
  sites: Omit<Site, 'xyz' | 'abc'>[] | Uint8Array
  // Set only by sources whose schema fixes atom identity to its row for the entire run.
  // Generic structure sequences make no identity claim based on equal counts or species.
  topology?: { kind: 'fixed-order'; revision: number }
  vector_keys: string[]
  available_vector_keys?: string[]
  scalar_columns?: Record<string, Float64Array>
  coordinates: Float64Array
  // Display preparation wraps periodic coordinates once, before transfer to the renderer.
  // Source reads and independently owned analysis packets keep their original coordinates.
  wrapped?: true
  // Rounded for display in motion (FrameChannels.precision), at most range / 131070 off:
  // exports re-read the source; a paused viewer re-reads it exactly, so measurements made
  // before that copy lands see the rounded coordinates
  approximate?: true
}

export function wrap_frame_coordinates(data: NumericFrame): NumericFrame {
  if (data.wrapped) return data
  let coordinates = data.coordinates
  const width = site_stride(data.vector_keys)
  const { lattice } = data.structure
  const pbc = lattice?.pbc
  if (lattice && pbc?.some(Boolean)) {
    const [periodic_a, periodic_b, periodic_c] = pbc
    const end = data.sites.length * width
    let outside = false
    for (let offset = 0; offset < end; offset += width) {
      if (
        (periodic_a && (coordinates[offset + 3] < 0 || coordinates[offset + 3] >= 1)) ||
        (periodic_b && (coordinates[offset + 4] < 0 || coordinates[offset + 4] >= 1)) ||
        (periodic_c && (coordinates[offset + 5] < 0 || coordinates[offset + 5] >= 1))
      ) {
        outside = true
        break
      }
    }
    if (outside) {
      coordinates = coordinates.slice()
      // Hoist the basis while preserving create_frac_to_cart's multiply/add order.
      const [
        [basis_a_x, basis_a_y, basis_a_z],
        [basis_b_x, basis_b_y, basis_b_z],
        [basis_c_x, basis_c_y, basis_c_z],
      ] = lattice.matrix
      for (let offset = 0; offset < end; offset += width) {
        const raw_a = coordinates[offset + 3]
        const raw_b = coordinates[offset + 4]
        const raw_c = coordinates[offset + 5]
        const frac_a = periodic_a ? wrap_frac_coord(raw_a) : raw_a
        const frac_b = periodic_b ? wrap_frac_coord(raw_b) : raw_b
        const frac_c = periodic_c ? wrap_frac_coord(raw_c) : raw_c
        coordinates[offset] = basis_a_x * frac_a + basis_b_x * frac_b + basis_c_x * frac_c
        coordinates[offset + 1] = basis_a_y * frac_a + basis_b_y * frac_b + basis_c_y * frac_c
        coordinates[offset + 2] = basis_a_z * frac_a + basis_b_z * frac_b + basis_c_z * frac_c
        coordinates[offset + 3] = frac_a
        coordinates[offset + 4] = frac_b
        coordinates[offset + 5] = frac_c
      }
    }
  }
  return { ...data, coordinates, wrapped: true }
}

export function select_frame_channels(
  frame: NumericFrame,
  channels?: FrameChannels,
): NumericFrame {
  if (!channels?.vectors) return frame
  const available = frame.available_vector_keys ?? frame.vector_keys
  // Fixed-schema sources advertise their channels even when values are missing. Generic
  // frame sequences may instead gain/lose properties between steps.
  for (const key of channels.vectors)
    if (frame.available_vector_keys && !available.includes(key))
      throw new Error(`Unknown trajectory vector channel: ${key}`)
  const selected = frame.vector_keys.filter((key) => channels.vectors?.includes(key))
  if (selected.length === frame.vector_keys.length) return frame
  const source_width = site_stride(frame.vector_keys)
  const target_width = site_stride(selected)
  const source_offsets = selected.map((key) => vector_offset(frame.vector_keys.indexOf(key)))
  const coordinates = new Float64Array(frame.sites.length * target_width)
  for (let idx = 0; idx < frame.sites.length; idx++) {
    const source = idx * source_width
    const target = idx * target_width
    for (let axis = 0; axis < 6; axis++)
      coordinates[target + axis] = frame.coordinates[source + axis]
    for (let column = 0; column < source_offsets.length; column++) {
      for (let axis = 0; axis < 3; axis++)
        coordinates[target + vector_offset(column) + axis] =
          frame.coordinates[source + source_offsets[column] + axis]
    }
  }
  return { ...frame, coordinates, vector_keys: selected, available_vector_keys: available }
}

export const encode_frame = ({ structure, ...header }: TrajectoryFrame): NumericFrame => {
  const { sites, ...cell } = structure
  const vector_keys = Object.keys(sites[0]?.properties ?? {}).filter(
    (key) =>
      key !== `__proto__` &&
      sites.every(({ properties }) => {
        const vector = properties?.[key]
        return (
          Object.hasOwn(properties, key) &&
          Array.isArray(vector) &&
          vector.length === 3 &&
          typeof vector[0] === `number` &&
          typeof vector[1] === `number` &&
          typeof vector[2] === `number` &&
          Object.keys(vector).length === 3
        )
      }),
  )
  // Dense finite numeric scalars (LAMMPS id/type, charges) travel as columns too, sparing the
  // slow structuredClone(records) path
  const scalar_keys = Object.keys(sites[0]?.properties ?? {}).filter(
    (key) =>
      key !== `__proto__` &&
      !vector_keys.includes(key) &&
      sites.every(
        ({ properties }) =>
          Object.hasOwn(properties, key) &&
          typeof properties[key] === `number` &&
          Number.isFinite(properties[key]),
      ),
  )
  const scalar_columns = Object.fromEntries(
    scalar_keys.map((key) => [
      key,
      Float64Array.from(sites, ({ properties }) => properties[key] as number),
    ]),
  )
  const columnar_keys = new Set([...vector_keys, ...scalar_keys])
  const width = site_stride(vector_keys)
  const coordinates = new Float64Array(sites.length * width)
  const elements = new Uint8Array(sites.length)
  let standard_sites = true
  for (let idx = 0; idx < sites.length; idx++) {
    const { xyz, abc, species, label, properties } = sites[idx]
    const offset = idx * width
    coordinates.set(xyz, offset)
    coordinates.set(abc, offset + 3)
    for (let vector_idx = 0; vector_idx < vector_keys.length; vector_idx++) {
      coordinates.set(
        properties[vector_keys[vector_idx]] as number[],
        offset + vector_offset(vector_idx),
      )
    }
    if (!standard_sites) continue
    const entry = species[0]
    const atomic_number = entry && symbol_to_atomic_number(entry.element)
    standard_sites = Boolean(
      atomic_number &&
      species.length === 1 &&
      Object.keys(species).length === 1 &&
      entry.occu === 1 &&
      has_exact_fields(entry, SPECIES_FIELDS) &&
      label === `${entry.element}${idx + 1}` &&
      has_exact_fields(sites[idx], SITE_FIELDS) &&
      Object.keys(properties).length === columnar_keys.size,
    )
    if (atomic_number) elements[idx] = atomic_number
  }
  const snapshot = {
    ...structuredClone({ header, structure: cell }),
    vector_keys,
    coordinates,
    ...(scalar_keys.length > 0 && { scalar_columns }),
  }
  if (standard_sites) return { ...snapshot, sites: elements }
  const records = sites.map(({ xyz: _xyz, abc: _abc, ...site }) => {
    if (columnar_keys.size > 0) {
      site.properties = Object.fromEntries(
        Object.entries(site.properties).filter(([key]) => !columnar_keys.has(key)),
      )
    }
    return site
  })
  return { ...snapshot, sites: clone_record(records) }
}

// structuredClone's result for frame data, 6x faster per site: arrays (named keys included)
// and plain objects of any realm (worker packets) are copied here, anything else (typed
// arrays, maps) is structured-cloned
const clone_record = <Value>(value: Value): Value => {
  if (typeof value !== `object` || value === null) return value
  if (Array.isArray(value)) {
    const copy: unknown[] = Array(value.length) // keeps holes
    let n_items = 0
    for (let idx = 0; idx < value.length; idx++) {
      if (!(idx in value)) continue
      copy[idx] = clone_record(value[idx])
      n_items++
    }
    // named keys (a force vector's unit) follow the indices
    const keys = Object.keys(value)
    for (const key of keys.slice(n_items))
      Reflect.set(copy, key, clone_record(Reflect.get(value, key)))
    return copy as Value
  }
  const proto: unknown = Object.getPrototypeOf(value)
  const is_plain = proto === null || Object.getPrototypeOf(proto) === null
  // assigning a `__proto__` key would set the copy's prototype instead
  if (!is_plain || Object.hasOwn(value, `__proto__`)) return structuredClone(value)
  const copy: Record<string, unknown> = {}
  for (const key of Object.keys(value)) copy[key] = clone_record(Reflect.get(value, key))
  return copy as Value
}

// Every frame owns its records: phonon runs hand each frame the same site records and cell,
// and an edit to one frame must not move the others
export const materialize_frame = (frame: NumericFrame): TrajectoryFrame => {
  const { header, structure, sites, vector_keys, coordinates } = frame
  return {
    ...clone_record(header),
    structure: {
      ...clone_record(structure),
      sites: Array.from({ length: sites.length }, (_unused, idx) => {
        const offset = idx * site_stride(vector_keys)
        const xyz: Site[`xyz`] = [
          coordinates[offset],
          coordinates[offset + 1],
          coordinates[offset + 2],
        ]
        const abc: Site[`abc`] = [
          coordinates[offset + 3],
          coordinates[offset + 4],
          coordinates[offset + 5],
        ]
        let site: Site
        if (sites instanceof Uint8Array) {
          const element = element_from_atomic_number(sites[idx])
          if (!element)
            throw new Error(`Invalid atomic number ${sites[idx]} at site ${display_idx(idx)}`)
          site = make_site(element, abc, xyz, `${element}${idx + 1}`)
        } else site = { ...clone_record(sites[idx]), xyz, abc }
        write_site_properties(frame, idx, site.properties)
        return site
      }),
    },
  }
}

// HDF5 readers load contiguous vec3 arrays; the frame stores them beside each atom's coordinates.
export function write_frame_vector(
  frame: NumericFrame,
  column: number,
  values: ArrayLike<number>,
): void {
  const width = site_stride(frame.vector_keys)
  for (let idx = 0; idx < frame.sites.length; idx++) {
    const source = idx * 3
    const target = idx * width + vector_offset(column)
    frame.coordinates[target] = values[source]
    frame.coordinates[target + 1] = values[source + 1]
    frame.coordinates[target + 2] = values[source + 2]
  }
}

// Materialization is explicit at consumers that need editable Site records. Numeric frames
// remain immutable snapshots; cached/source buffers must never be transferred or recycled.
export function materialize_frame_result(result: NumericFrame): TrajectoryFrame
export function materialize_frame_result(
  result: Promise<NumericFrame>,
): Promise<TrajectoryFrame>
export function materialize_frame_result(
  result: NumericFrame | Promise<NumericFrame>,
): TrajectoryFrame | Promise<TrajectoryFrame>
export function materialize_frame_result(
  result: NumericFrame | Promise<NumericFrame>,
): TrajectoryFrame | Promise<TrajectoryFrame> {
  return result instanceof Promise ? result.then(materialize_frame) : materialize_frame(result)
}

// The largest site vector magnitude per vector key over a run's frames: arrows in every frame
// scale to it (see VectorGeometrySettings), so they shrink as a relaxation converges
export type VectorMaxima = Readonly<Record<string, number>>

// Largest finite squared norm of the vec3s at offset, offset + stride, ... of `values`, -1 if
// none is finite. Squared norms: 9x faster than Math.hypot, within 4.3e-16 relative of it; a
// component past ~1e154 overflows to Infinity and is skipped like a non-finite vector.
export function max_squared_norm(
  values: ArrayLike<number>,
  offset: number,
  stride: number,
): number {
  let max_squared = -1
  for (let idx = offset; idx < values.length; idx += stride) {
    const squared = values[idx] ** 2 + values[idx + 1] ** 2 + values[idx + 2] ** 2
    if (squared > max_squared && Number.isFinite(squared)) max_squared = squared
  }
  return max_squared
}

// Raise `maxima` to this frame's largest magnitude per vector key, read as the arrows read
// them (vector_reader): dense vector columns, scalar columns as z vectors (overriding a dense
// vector of the same name) and sparse vectors on site records. Non-finite vectors are skipped,
// and a key gets an entry only once it has a finite vector.
export function raise_vector_maxima(
  frame: NumericFrame,
  maxima: Record<string, number>,
): void {
  const { vector_keys, scalar_columns = {}, coordinates, sites } = frame
  const raise = (key: string, max_squared: number): void => {
    if (max_squared >= 0) maxima[key] = Math.max(maxima[key] ?? 0, Math.sqrt(max_squared))
  }
  const width = site_stride(vector_keys)
  for (const [column, key] of vector_keys.entries()) {
    if (is_vector_key(key) && !Object.hasOwn(scalar_columns, key))
      raise(key, max_squared_norm(coordinates, vector_offset(column), width))
  }
  for (const [key, values] of Object.entries(scalar_columns)) {
    if (!is_vector_key(key)) continue
    let max_squared = -1
    for (const value of values)
      if (value * value > max_squared && Number.isFinite(value)) max_squared = value * value
    raise(key, max_squared)
  }
  if (sites instanceof Uint8Array) return
  for (const { properties } of sites) {
    for (const key of Object.keys(properties ?? {})) {
      const vector = is_vector_key(key) && try_parse_vec3(properties[key])
      if (vector) raise(key, max_squared_norm(vector, 0, 3))
    }
  }
}

// Fold of raise_vector_maxima over the given frames
export function vector_maxima(
  frame_indices: Iterable<number>,
  read: (frame_idx: number) => NumericFrame,
): VectorMaxima {
  const maxima: Record<string, number> = {}
  for (const frame_idx of frame_indices) raise_vector_maxima(read(frame_idx), maxima)
  return maxima
}

// A frame's buffers to move with it (a shared one is not transferable: it is shared as is)
export const frame_transfers = (frame: NumericFrame): ArrayBuffer[] =>
  [
    ...new Set([
      frame.coordinates.buffer,
      ...(frame.sites instanceof Uint8Array ? [frame.sites.buffer] : []),
      ...Object.values(frame.scalar_columns ?? {}).map((column) => column.buffer),
    ]),
  ].filter((buffer) => buffer instanceof ArrayBuffer)

// Direct MD decoder output: no Site, species record, label or per-atom vector allocations.
// By default the source guarantees fixed row identity and supplies topology revision changes;
// `fixed_order: false` makes no identity claim, which is exactly encode_frame's output for the
// same standard sites (text formats decode straight to it).
export function create_numeric_md_frame(
  positions: ArrayLike<number>,
  numbers: Uint8Array,
  lattice_matrix: Matrix3x3 | undefined,
  pbc: Pbc | undefined,
  step: number,
  metadata: Record<string, unknown>,
  vector_keys: string[],
  { fixed_order = true, warn }: { fixed_order?: boolean; warn?: WarnFn } = {},
): NumericFrame & { sites: Uint8Array } {
  if (positions.length !== numbers.length * 3)
    throw new Error(`MD frame has ${positions.length} coordinates for ${numbers.length} atoms`)
  const lattice = lattice_matrix ? make_lattice(lattice_matrix, pbc) : undefined
  const convert = lattice_matrix
    ? cart_to_frac_with_fallback(lattice_matrix, {
        context: `lattice ${JSON.stringify(lattice_matrix)}`,
        warn,
      }).convert
    : undefined
  const width = site_stride(vector_keys)
  const coordinates = new Float64Array(numbers.length * width)
  const xyz: Vec3 = [0, 0, 0]
  const fractional: Vec3 = [0, 0, 0]
  for (let idx = 0; idx < numbers.length; idx++) {
    const offset = idx * width
    xyz[0] = positions[idx * 3]
    xyz[1] = positions[idx * 3 + 1]
    xyz[2] = positions[idx * 3 + 2]
    if (!Number.isFinite(xyz[0]) || !Number.isFinite(xyz[1]) || !Number.isFinite(xyz[2]))
      throw new TypeError(
        `Invalid position at site ${display_idx(idx)}: expected 3 finite coordinates`,
      )
    coordinates[offset] = xyz[0]
    coordinates[offset + 1] = xyz[1]
    coordinates[offset + 2] = xyz[2]
    if (convert) {
      convert(xyz, fractional)
      coordinates[offset + 3] = fractional[0]
      coordinates[offset + 4] = fractional[1]
      coordinates[offset + 5] = fractional[2]
    }
  }
  return {
    header: { step, metadata: lattice ? { ...metadata, volume: lattice.volume } : metadata },
    structure: lattice ? { lattice } : {},
    sites: numbers,
    ...(fixed_order && { topology: { kind: `fixed-order`, revision: 0 } as const }),
    vector_keys,
    coordinates,
  }
}

// A viewer projection never enters a run cache or an analysis result. Fixed topology reuses
// species and labels; coordinates/properties get fresh references so Svelte invalidates
// tooltips, measurements and tables and retained display frames never change underneath them.
// Topology-less text formats (extxyz, XDATCAR, LAMMPS) encode standard sites as element bytes,
// so byte-identical frames share row identity too and the scene keeps its in-place coordinate
// path instead of rebuilding every site record (104k atoms: 114 -> 26 ms per frame switch).
export class FrameView {
  private topology?: {
    revision?: number
    count: number
    identities: Pick<Site, 'species' | 'label'>[]
    elements?: Uint8Array // element bytes of a topology-less frame
  }
  clear(): void {
    this.topology = undefined
  }

  update(unwrapped: NumericFrame): TrajectoryFrame {
    const data = wrap_frame_coordinates(unwrapped)
    const { sites } = data
    const fixed =
      data.topology?.kind === `fixed-order` && sites instanceof Uint8Array
        ? data.topology
        : undefined
    const elements = !data.topology && sites instanceof Uint8Array ? sites : undefined
    const previous = this.topology
    const same_rows = fixed
      ? fixed.revision === previous?.revision && sites.length === previous.count
      : Boolean(elements && previous?.elements && same_values(elements, previous.elements))
    const topology =
      previous && same_rows
        ? previous
        : (this.topology = {
            revision: fixed?.revision,
            count: sites.length,
            identities: [],
            // a copy: a preparation worker transfers the frame's own array away
            elements: elements?.slice(),
          })
    let frame: TrajectoryFrame
    if (sites instanceof Uint8Array) {
      const columns = new NumericSites(
        sites,
        data.coordinates,
        data.vector_keys,
        topology.identities,
        data.scalar_columns,
      )
      const structure: AnyStructure = {
        ...structuredClone(data.structure),
        get sites() {
          return columns.materialize()
        },
      }
      numeric_sites.set(structure, columns)
      if (data.topology || elements) snapshot_topologies.set(structure, topology)
      // Fresh top-level references for Svelte; a deep clone is too slow for large frames
      frame = {
        ...data.header,
        metadata: data.header.metadata && { ...data.header.metadata },
        structure,
      }
    } else frame = materialize_frame(data)
    if (data.available_vector_keys)
      register_structure_vectors(frame.structure, data.available_vector_keys)
    return frame
  }
}
