// Measured dispersions (e.g. inelastic neutron scattering) over model band structures: their
// parsing, the mapping of their q-points onto the band path through a cell transformation and the
// crystal's point group, and the models' deviations from them
import { clamp, is_plain_object } from 'svelte-widgets/utils'
import type { MoyoDataset } from '@spglib/moyo-wasm'
import type { Matrix3x3, Vec2, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { canonical_frequency_unit, convert_frequencies } from './frequency-units.ts'
import { branch_segment_keys, branch_x } from './helpers.ts'
import {
  median_step,
  MODE_VALUES_PATH_TOL,
  path_segments,
  project_qpoints_onto_path,
} from './mode-values.ts'
import type { PathProjection } from './mode-values.ts'
import type { BaseBandStructure } from './types.ts'

// A parsed ExperimentalDispersion: frequencies and uncertainties in the bands' data unit (THz
// for phonons, eV for electrons) and the cell as `primitive`, `conventional` or a matrix
export interface ParsedExperimental {
  label: string
  qpoints: Vec3[]
  frequencies: number[]
  uncertainties: number[] | null
  cell: `primitive` | `conventional` | Matrix3x3
}

const EXPERIMENTAL_FIELDS = new Set([
  `label`,
  `qpoints`,
  `frequencies`,
  `uncertainties`,
  `unit`,
  `cell`,
])

// Measured points from their (JSON) form, in the bands' data unit: throws naming the field that
// is wrong. A `unit` applies to phonon frequencies only (electronic energies are always eV).
export function normalize_experimental(raw: unknown, is_phonon: boolean): ParsedExperimental {
  if (!is_plain_object(raw)) throw new Error(`must be an object`)
  const unknown_key = Object.keys(raw).find((key) => !EXPERIMENTAL_FIELDS.has(key))
  if (unknown_key !== undefined) throw new Error(`${unknown_key}: unknown field`)
  const { label, qpoints, frequencies, uncertainties, unit, cell = `primitive` } = raw
  if (typeof label !== `string`) throw new TypeError(`label must be a string`)
  if (!Array.isArray(qpoints) || !qpoints.every(math.is_finite_vec3)) {
    throw new Error(`qpoints must be an array of 3 finite reduced coordinates each`)
  }
  // finite numbers ≥ min, one per q-point
  const per_qpoint = (name: string, values: unknown, min = -Infinity) => {
    if (
      !Array.isArray(values) ||
      values.length !== qpoints.length ||
      !values.every((val) => typeof val === `number` && Number.isFinite(val) && val >= min)
    ) {
      throw new Error(`${name} must be ${qpoints.length} finite numbers, one per q-point`)
    }
    return values as number[]
  }
  if (unit !== undefined && !is_phonon) {
    throw new Error(`unit applies to phonon frequencies only (electronic energies are in eV)`)
  }
  const from_unit = unit === undefined ? `THz` : canonical_frequency_unit(unit)
  const to_data_unit = (values: number[]) =>
    is_phonon ? convert_frequencies(values, `THz`, from_unit) : values
  if (
    cell !== `primitive` &&
    cell !== `conventional` &&
    !(math.is_finite_matrix3x3(cell) && math.det_3x3(cell) !== 0)
  ) {
    throw new Error(`cell must be 'primitive', 'conventional' or a non-singular 3x3 matrix`)
  }
  return {
    label,
    qpoints,
    frequencies: to_data_unit(per_qpoint(`frequencies`, frequencies)),
    uncertainties:
      uncertainties === undefined
        ? null
        : to_data_unit(per_qpoint(`uncertainties`, uncertainties, 0)),
    cell,
  }
}

// Reduced q-points of a cell with lattice a_cell = P·a in the reciprocal basis of `a`: q·a_cell
// = P·(q·a), so the band-basis coordinates are P⁻¹ times the cell's
export const qpoints_to_band_basis = (qpoints: readonly Vec3[], cell: Matrix3x3): Vec3[] => {
  const inverse = math.inverse_3x3(cell)
  return qpoints.map((qpoint) => math.mul_3x3_vec3(inverse, qpoint))
}

// A matrix that should be integer (a lattice-to-lattice map) rounded to it: an entry further
// than this off a whole number means the two lattices do not describe one crystal in one frame
const INTEGER_MATRIX_TOL = 0.05
const round_integer_matrix = (
  matrix: Matrix3x3,
  name: string,
  lattices = `the structure and the band structure`,
): Matrix3x3 => {
  const rounded = matrix.map((row) => row.map((val) => Math.round(val) + 0)) as Matrix3x3 // no -0
  const worst = Math.max(
    ...matrix.flat().map((val, idx) => Math.abs(val - rounded.flat()[idx])),
  )
  if (!(worst <= INTEGER_MATRIX_TOL)) {
    throw new Error(
      `${name} is not integer in the band structure's basis (an entry is ${worst.toPrecision(2)} off): ${lattices} must describe one lattice in one Cartesian frame`,
    )
  }
  return rounded
}

// The crystal's symmetry in the band structure's reciprocal basis (rows b_i of `recip_lattice`,
// 2π included), from a moyo analysis of a structure with lattice `structure_lattice` (rows, in
// the same Cartesian frame): `rotations` act on reduced q (column vectors, q' = Q·q);
// `conventional` is the conventional cell as the matrix P of ExperimentalDispersion.cell
// (a_conv = P·a).
export function band_basis_symmetry(
  sym_data: Pick<MoyoDataset, `operations` | `std_linear`>,
  structure_lattice: Matrix3x3,
  recip_lattice: Matrix3x3,
): { rotations: Matrix3x3[]; conventional: Matrix3x3 } {
  const { transpose_3x3: transpose, inverse_3x3: inverse, dot } = math
  // A direct-space rotation W (x' = W·x in the structure's fractional basis) is the Cartesian
  // R = Lᵀ·W·L⁻ᵀ, which acts on k = Bᵀ·q as on r, so q' = B⁻ᵀ·R·Bᵀ·q
  const left = dot(transpose(inverse(recip_lattice)), transpose(structure_lattice))
  const right = dot(transpose(inverse(structure_lattice)), transpose(recip_lattice))
  const rotations = sym_data.operations.map(({ rotation }) => {
    const in_band_basis = dot(dot(left, math.mat3x3_from_flat_col_major(rotation)), right)
    return round_integer_matrix(in_band_basis, `A point-group rotation`)
  })
  // moyo: x_std = L⁻¹·x_input, so the rows of Lᵀ are the conventional vectors in the
  // structure's fractional basis, and P = C·a⁻¹ with a = 2π·B⁻ᵀ the band structure's lattice
  const conv_cart = dot(
    transpose(math.mat3x3_from_flat_col_major(sym_data.std_linear)),
    structure_lattice,
  )
  const band_lattice = math.reciprocal_lattice(recip_lattice, { two_pi: true })
  return {
    rotations,
    conventional: round_integer_matrix(
      dot(conv_cart, inverse(band_lattice)),
      `The conventional cell`,
    ),
  }
}

// q-points and rotations reduced in the reciprocal basis `from` (rows b_i) re-expressed in `to`,
// another reduced setting of one lattice in one Cartesian frame (a strained copy's is the same
// setting): k = Bᵀ·q, so q_to = M·q with M = B_to⁻ᵀ·B_fromᵀ rounded to the integer matrix it
// must be, and Q_to = M·Q·M⁻¹
export function to_reciprocal_basis(
  qpoints: readonly Vec3[],
  rotations: readonly Matrix3x3[],
  from: Matrix3x3,
  to: Matrix3x3,
): { qpoints: Vec3[]; rotations: Matrix3x3[] } {
  const { transpose_3x3: transpose, inverse_3x3: inverse, dot } = math
  const to_inverse = inverse(to)
  const change = round_integer_matrix(
    transpose(dot(from, to_inverse)), // (B_from·B_to⁻¹)ᵀ
    `The first band structure's reciprocal basis`,
    `the band structures`,
  )
  const change_inv = inverse(change)
  return {
    qpoints: qpoints.map((qpoint) => math.mul_3x3_vec3(change, qpoint)),
    rotations: rotations.map((rotation) => dot(dot(change, rotation), change_inv)),
  }
}

// Where on the plotted path (x as in Bands' x_positions) each measured q-point (reduced in the
// band structure's reciprocal basis) lies: any of its images ±Q·q under the identity and
// `rotations` (± as ω(q) = ω(-q), time reversal) within `rel_tol` path steps of the path (see project_qpoints_onto_path). One q-point lands wherever
// the path passes an equivalent point; images landing within the tolerance of one another on
// one branch or across a continuous joint (one point reached through several rotations) count
// once, where the closest of them lands. Sorted by q-point, then x.
export function project_experimental(
  band_struct: BaseBandStructure,
  recip_lattice: Matrix3x3,
  qpoints: readonly Vec3[],
  rotations: readonly Matrix3x3[],
  x_positions: Record<string, Vec2>,
  rel_tol = MODE_VALUES_PATH_TOL,
): PathProjection[] {
  const [images, owners]: [Vec3[], number[]] = [[], []]
  for (const [q_idx, qpoint] of qpoints.entries()) {
    const seen = new Set<string>()
    for (const rotation of [math.IDENTITY_3X3, ...rotations]) {
      const image = math.mul_3x3_vec3(rotation, qpoint)
      for (const signed of [image, math.scale(image, -1)]) {
        // periodic images project alike, so one per class (to 1e-9 of a period)
        const key = signed
          .map((coord) => Math.round((coord - Math.floor(coord)) * 1e9) % 1e9)
          .join(`,`)
        if (seen.has(key)) continue
        seen.add(key)
        images.push(signed)
        owners.push(q_idx)
      }
    }
  }
  // the projection tolerance in plot x: x runs proportional to path distance
  const segments = path_segments(band_struct, x_positions)
  const x_tol = rel_tol * median_step(segments.map(({ x_range: [start, end] }) => end - start))
  const projections = project_qpoints_onto_path(
    band_struct,
    recip_lattice,
    images,
    x_positions,
    rel_tol,
  )
    .map((projection) => ({ ...projection, q_idx: owners[projection.q_idx] }))
    .toSorted((lhs, rhs) => lhs.q_idx - rhs.q_idx || lhs.x - rhs.x)
  // branch pairs the path runs through continuously (a jump's two sides may both be landed on)
  const joints = new Set(
    segments.flatMap(({ key, continues }, idx) => {
      const prev_key = segments[idx - 1]?.key
      return continues && prev_key !== key ? [`${prev_key} ${key}`, `${key} ${prev_key}`] : []
    }),
  )
  const by_qpoint = new Map<number, PathProjection[]>()
  for (const projection of projections) {
    const { q_idx, x, segment_key, distance } = projection
    const landed = by_qpoint.get(q_idx) ?? []
    by_qpoint.set(q_idx, landed)
    // an earlier landing at this place: within the tolerance on its branch or across a joint
    const twin = landed.findIndex(
      (other) =>
        x - other.x <= x_tol &&
        (other.segment_key === segment_key ||
          joints.has(`${other.segment_key} ${segment_key}`)),
    )
    if (twin === -1) landed.push(projection)
    else if (distance < landed[twin].distance) landed[twin] = projection
  }
  return [...by_qpoint.values()].flat()
}

// A model's frequencies at plot x on the branch keyed `segment_key`: each of its bands (both
// spins, if polarized), interpolated linearly between the branch's q-points (x as in Bands'
// x_positions). null where the model has no such branch.
export function band_sampler(
  band_struct: BaseBandStructure,
  x_positions: Record<string, Vec2>,
): (segment_key: string, x: number) => number[] | null {
  const keys = branch_segment_keys(band_struct)
  const channels = [...band_struct.bands, ...(band_struct.spin_down_bands ?? [])]
  // each plotted branch's first q-point and its q-points' x
  const branches = new Map(
    band_struct.branches.flatMap((branch, branch_idx) => {
      const x_range = x_positions[keys[branch_idx]]
      if (!x_range) return []
      const { start_index: start, end_index: end } = branch
      const x_vals = Array.from({ length: end - start + 1 }, (_, off) =>
        branch_x(band_struct, branch, x_range, start + off),
      )
      return [[keys[branch_idx], { start, x_vals }] as const]
    }),
  )
  return (segment_key, x) => {
    const branch = branches.get(segment_key)
    if (!branch) return null
    const { start, x_vals } = branch
    // the last q-point at or before x (x past either end clamps to it)
    const lo = clamp(math.partition_point(x_vals, (val) => val <= x) - 1, 0, x_vals.length - 1)
    const hi = Math.min(lo + 1, x_vals.length - 1)
    const span = x_vals[hi] - x_vals[lo]
    const frac = span > 0 ? clamp((x - x_vals[lo]) / span, 0, 1) : 0
    return channels.map(
      (band) => band[start + lo] + frac * (band[start + hi] - band[start + lo]),
    )
  }
}

// The order-preserving one-to-one assignment of ascending `measured` values to as many or more
// ascending `model` values with the least summed squared deviation (for a convex cost the best
// of all one-to-one assignments): each measured value's model value. O(measured × model).
function match_sorted(measured: readonly number[], model: readonly number[]): number[] {
  const [n_meas, n_model] = [measured.length, model.length]
  // cost[row][col]: least cost of the first `row` measured values on the first `col` bands
  const width = n_model + 1
  const cost = new Float64Array((n_meas + 1) * width).fill(Infinity)
  cost.fill(0, 0, width)
  for (let row = 1; row <= n_meas; row++) {
    for (let col = row; col <= n_model; col++) {
      const matched =
        cost[(row - 1) * width + col - 1] + (model[col - 1] - measured[row - 1]) ** 2
      cost[row * width + col] = Math.min(cost[row * width + col - 1], matched)
    }
  }
  const assigned: number[] = []
  for (let [row, col] = [n_meas, n_model]; row > 0; col--) {
    // band `col` unused where skipping it costs as much
    if (cost[row * width + col] === cost[row * width + col - 1]) continue
    assigned[row - 1] = model[col - 1]
    row--
  }
  return assigned
}

// RMS deviation over `count` points
export interface RmsDeviation {
  rms: number
  count: number
}

// One model's deviation from the measured points (data unit): ω_model − ω_exp per projected
// point (null where the model has no such branch), its RMS per path branch (keyed as Bands'
// x_positions) and overall, where each measured q-point counts once (its mean square deviation
// over the places it lands on the path), null without points. The measured modes at one
// q-point (entries of equal coordinates) match the model's bands where it lands one-to-one (see
// match_sorted); equivalent q-points written apart are measured apart, so match apart.
export interface ModelDeviation {
  label: string
  deltas: (number | null)[]
  segments: Record<string, RmsDeviation>
  overall: RmsDeviation | null
}

const rms_of = (squares: number[]): RmsDeviation => ({
  rms: Math.sqrt(math.mean(squares)),
  count: squares.length,
})

// Each model's deviation from the measured points (frequencies in the data unit) at `points`
export function model_deviations(
  models: readonly { label: string; band_struct: BaseBandStructure }[],
  points: readonly PathProjection[],
  { qpoints, frequencies }: Pick<ParsedExperimental, `qpoints` | `frequencies`>,
  x_positions: Record<string, Vec2>,
): ModelDeviation[] {
  const measured = (idx: number) => frequencies[points[idx].q_idx]
  // the modes of each q-point at each place it lands (branch and x), by ascending value
  const places = Map.groupBy(points.keys(), (idx) => {
    const { q_idx, segment_key, x } = points[idx]
    return `${qpoints[q_idx].join(`,`)} ${segment_key} ${x}`
  })
  const groups = [...places.values()].map((group) =>
    group.toSorted((lhs, rhs) => measured(lhs) - measured(rhs)),
  )
  return models.map(({ label, band_struct }) => {
    const sample = band_sampler(band_struct, x_positions)
    const deltas: (number | null)[] = points.map(() => null)
    for (const group of groups) {
      const { segment_key, x } = points[group[0]]
      const bands = sample(segment_key, x)
      if (!bands) continue
      if (group.length > bands.length) {
        const qpoint = qpoints[points[group[0]].q_idx].join(`, `)
        throw new Error(
          `${group.length} measured modes at q = [${qpoint}] but ${label} has ${bands.length} bands (each measured mode at one q takes a band of its own)`,
        )
      }
      const matched = match_sorted(
        group.map(measured),
        bands.toSorted((lhs, rhs) => lhs - rhs),
      )
      for (const [rank, idx] of group.entries()) deltas[idx] = matched[rank] - measured(idx)
    }
    const covered = deltas.flatMap((delta, idx) =>
      delta === null ? [] : [{ ...points[idx], square: delta ** 2 }],
    )
    const squares = (group: typeof covered) => group.map(({ square }) => square)
    const per_qpoint = [...Map.groupBy(covered, ({ q_idx }) => q_idx).values()].map((group) =>
      math.mean(squares(group)),
    )
    const by_segment = Map.groupBy(covered, ({ segment_key }) => segment_key)
    return {
      label,
      deltas,
      segments: Object.fromEntries(
        [...by_segment].map(([key, group]) => [key, rms_of(squares(group))]),
      ),
      overall: per_qpoint.length > 0 ? rms_of(per_qpoint) : null,
    }
  })
}
