// Trajectory from a `matterviz-binary-v1` envelope (kind 'trajectory', wire format in
// extensions/anywidget/readme.md). Arrays stay the decoded typed arrays, each frame encoded on
// read into a numeric MD frame, so no per-site JS objects exist beyond frame 0's preview.
// The run borrows the payload's buffers (zero-copy), so they must stay unmodified for its life.
import { element_core } from '#lib/element/core.ts'
import { element_from_atomic_number } from '#lib/element/helpers.ts'
import { checked_array, decode_binary_envelope } from '#lib/io/binary-arrays.ts'
import type { BinaryArray } from '#lib/io/binary-arrays.ts'
import { AMU_PER_A3_TO_G_PER_CM3 } from '#lib/constants.ts'
import { display_idx } from '#lib/labels.ts'
import { is_pbc, type Matrix3x3 } from '#lib/math.ts'
import { TIME_UNIT_TO_THZ } from '#lib/spectral/frequency-units.ts'
import { make_lattice } from '#lib/structure/parsers/shared.ts'
import { is_vector_key } from '#lib/structure/vectors.ts'
import type { LatticeType } from '#lib/structure/index.ts'
import { is_plain_object } from 'svelte-widgets/utils'
import { BOOKKEEPING_METADATA_KEYS } from './extract.ts'
import { create_numeric_md_frame, max_squared_norm, write_frame_vector } from './frame.ts'
import { ForceStats } from './helpers.ts'
import type { TrajectoryMetadata } from './index.ts'
import type { TrajectoryProvenance, TrajectoryRun } from './run.ts'
import { numeric_run } from './runs/memory.ts'

const RESERVED = new Set([`positions`, `numbers`, `lattice`, `steps`, `frame_stress`])
const LATTICE_PARAMS = [`a`, `b`, `c`, `alpha`, `beta`, `gamma`] as const
const FIELDS = [`pbc`, `metadata`, `time_step`]
const TIME_UNITS = Object.keys(TIME_UNIT_TO_THZ)

// Values of an array that must hold only finite numbers (indexed loop: millions of values)
function finite_values({ values }: BinaryArray, name: string): BinaryArray[`values`] {
  const { length } = values
  for (let idx = 0; idx < length; idx++) {
    if (!Number.isFinite(values[idx]))
      throw new RangeError(`Binary array '${name}' has non-finite value at flat index ${idx}`)
  }
  return values
}

const matrix_at = (values: ArrayLike<number>, offset: number): Matrix3x3 => [
  [values[offset], values[offset + 1], values[offset + 2]],
  [values[offset + 3], values[offset + 4], values[offset + 5]],
  [values[offset + 6], values[offset + 7], values[offset + 8]],
]

export function trajectory_from_binary(
  payload: unknown,
  provenance: TrajectoryProvenance = {},
): TrajectoryRun {
  const { arrays, fields } = decode_binary_envelope(payload, `trajectory`)
  const unknown_field = Object.keys(fields).find((key) => !FIELDS.includes(key))
  if (unknown_field !== undefined)
    throw new TypeError(
      `Binary trajectory has unknown field '${unknown_field}', expected ${FIELDS.join(`, `)}`,
    )
  const positions_array = checked_array(
    arrays.positions,
    `positions`,
    [null, null, 3],
    `float`,
  )
  const [n_frames, n_atoms] = positions_array.shape
  if (n_frames < 1 || n_atoms < 1) {
    throw new RangeError(
      `Binary trajectory needs at least 1 frame and 1 atom, got ${n_frames} x ${n_atoms}`,
    )
  }
  const positions = finite_values(positions_array, `positions`)

  const { lattice } = arrays
  const raw_numbers = checked_array(arrays.numbers, `numbers`, [n_atoms], `integer`).values
  const numbers = Uint8Array.from(raw_numbers)
  let total_mass = 0
  for (let idx = 0; idx < n_atoms; idx++) {
    const element = element_from_atomic_number(numbers[idx])
    if (numbers[idx] !== raw_numbers[idx] || !element)
      throw new RangeError(
        `Binary array 'numbers' has invalid atomic number ${raw_numbers[idx]} at atom ${display_idx(idx)}`,
      )
    if (lattice) total_mass += element_core.get(element)?.atomic_mass ?? 0
  }

  // One shared [3, 3] cell or one per frame [n_frames, 3, 3]
  const shared_cell = lattice?.shape.length === 2
  const cells =
    lattice &&
    finite_values(
      checked_array(lattice, `lattice`, shared_cell ? [3, 3] : [n_frames, 3, 3], `float`),
      `lattice`,
    )
  const cell_of = (frame_idx: number): Matrix3x3 | undefined =>
    cells && matrix_at(cells, shared_cell ? 0 : frame_idx * 9)
  const { pbc, metadata: run_metadata, time_step } = fields
  if (pbc !== undefined && !cells) throw new TypeError(`Binary trajectory pbc needs a lattice`)
  if (pbc !== undefined && !is_pbc(pbc))
    throw new TypeError(`Binary trajectory pbc must be 3 booleans, got ${JSON.stringify(pbc)}`)

  const step_values =
    arrays.steps && finite_values(checked_array(arrays.steps, `steps`, [n_frames]), `steps`)
  const step_of = (frame_idx: number): number => step_values?.[frame_idx] ?? frame_idx

  // frame_stress: raw per-frame stress tensors, Voigt [n_frames, 6] or row-major [n_frames, 9]
  let stress_at: ((frame_idx: number) => number[] | Matrix3x3) | undefined
  if (arrays.frame_stress) {
    const checked = checked_array(
      arrays.frame_stress,
      `frame_stress`,
      [n_frames, null],
      `float`,
    )
    const width = checked.shape[1]
    if (width !== 6 && width !== 9)
      throw new RangeError(`Binary frame_stress needs 6 or 9 components, got ${width}`)
    if (arrays.stress?.shape.length === 1)
      throw new TypeError(`Binary frame_stress conflicts with scalar channel 'stress'`)
    const values = finite_values(checked, `frame_stress`)
    stress_at = (frame_idx) =>
      width === 9
        ? matrix_at(values, frame_idx * 9)
        : Array.from(values.subarray(frame_idx * 6, (frame_idx + 1) * 6))
  }
  // Every other array is a per-atom vec3 channel [n_frames, n_atoms, 3] (force, velocity)
  // or a per-frame scalar [n_frames] (energy, temperature)
  const vectors: [string, BinaryArray[`values`]][] = []
  const scalars = new Map<string, BinaryArray[`values`]>()
  for (const [name, array] of Object.entries(arrays)) {
    if (RESERVED.has(name)) continue
    if (array.shape.length === 1)
      scalars.set(name, checked_array(array, name, [n_frames]).values)
    else {
      const checked = checked_array(array, name, [n_frames, n_atoms, 3], `float`)
      vectors.push([name, finite_values(checked, name)])
    }
  }
  const vector_keys = vectors.map(([name]) => name)
  // the run's vector maxima straight from the packed arrays: bit-identical to vector_maxima
  // over read() but 6-39x faster, since that encodes every frame for the scan (+54-106% parse
  // time from 1000 frames x 100 atoms to 10 frames x 200k atoms)
  const vector_max_magnitudes = Object.fromEntries(
    vectors.flatMap(([name, values]) => {
      const max_squared = is_vector_key(name) ? max_squared_norm(values, 0, 3) : -1
      return max_squared < 0 ? [] : [[name, Math.sqrt(max_squared)]]
    }),
  )
  // force_max/force_norm per frame from per-atom forces, as the file parsers record them; a
  // given finite value wins
  const frame_size = n_atoms * 3
  const force = vectors.find(([name]) => name === `force`)?.[1]
  if (force) {
    // Fill gaps in private copies, never the caller's buffers.
    const force_column = (name: string) => {
      const given = scalars.get(name)
      const values = given ? new Float64Array(given) : new Float64Array(n_frames).fill(NaN)
      scalars.set(name, values)
      return values
    }
    const maxima = force_column(`force_max`)
    const norms = force_column(`force_norm`)
    for (let idx = 0; idx < n_frames; idx++) {
      const need_max = !Number.isFinite(maxima[idx])
      const need_norm = !Number.isFinite(norms[idx])
      if (!need_max && !need_norm) continue
      const stats = new ForceStats()
      const end = (idx + 1) * frame_size
      for (let pos = idx * frame_size; pos < end; pos += 3)
        stats.add(force[pos], force[pos + 1], force[pos + 2])
      const { force_max, force_norm } = stats.result
      if (need_max) maxima[idx] = force_max
      if (need_norm) norms[idx] = force_norm
    }
  }

  if (run_metadata !== undefined && !is_plain_object(run_metadata))
    throw new TypeError(`Binary trajectory metadata must be an object`)
  if (
    time_step !== undefined &&
    !(
      is_plain_object(time_step) &&
      typeof time_step.value === `number` &&
      Number.isFinite(time_step.value) &&
      time_step.value > 0 &&
      TIME_UNITS.some((unit) => unit === time_step.unit)
    )
  )
    throw new TypeError(
      `Binary trajectory time_step must be { value: finite > 0, unit: ${TIME_UNITS.join(` | `)} }, got ${JSON.stringify(time_step)}`,
    )

  const read = (frame_idx: number) => {
    const offset = frame_idx * frame_size
    const metadata: Record<string, unknown> = Object.fromEntries(
      Array.from(scalars, ([name, values]) => [name, values[frame_idx]]),
    )
    if (stress_at) metadata.stress = stress_at(frame_idx)
    const frame = create_numeric_md_frame(
      positions.subarray(offset, offset + frame_size),
      numbers,
      cell_of(frame_idx),
      pbc,
      step_of(frame_idx),
      metadata,
      vector_keys,
    )
    for (const [column, [, values]] of vectors.entries())
      write_frame_vector(frame, column, values.subarray(offset, offset + frame_size))
    return frame
  }

  // Plot rows by full_data_extractor's precedence, without materialising sites: the real
  // step wins over a scalar named Step, a supplied finite density over the computed one
  let lattice_params: LatticeType | undefined
  const properties: TrajectoryMetadata[] = Array.from({ length: n_frames }, (_, frame_idx) => {
    const step = step_of(frame_idx)
    const row: Record<string, number> = { Step: step }
    for (const [name, values] of scalars) {
      const value = values[frame_idx]
      if (Number.isFinite(value) && name !== `Step` && !BOOKKEEPING_METADATA_KEYS.has(name))
        row[name] = value
    }
    const cell = cell_of(frame_idx)
    if (cell) {
      if (!shared_cell || !lattice_params) lattice_params = make_lattice(cell, pbc)
      row.volume = lattice_params.volume
      for (const param of LATTICE_PARAMS) row[param] = lattice_params[param]
      row.density ??= (AMU_PER_A3_TO_G_PER_CM3 * total_mass) / lattice_params.volume
    }
    return { frame_number: frame_idx, step, properties: row }
  })

  return numeric_run(n_frames, read, {
    provenance: {
      format: `binary`,
      // every decoded buffer, as a file's size would count it
      source_bytes: Object.values(arrays).reduce(
        (sum, { values }) => sum + values.byteLength,
        0,
      ),
      ...provenance,
    },
    // copy: unlike the numeric buffers, the host may reuse this JSON object
    metadata: { ...run_metadata },
    time_step: time_step as TrajectoryRun[`time_step`],
    properties,
    vector_max_magnitudes,
  })
}
