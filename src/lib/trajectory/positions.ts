// Kernels shared by every consumer of a flat frame-major position stream: MSD, VACF/VDOS,
// trajectory spectroscopy and the trajectory trails. Pure functions over Float64Array so Web
// Worker bundles can import them without dragging a component in.
import { fft_in_place, next_power_of_two } from '#lib/fft.ts'
import type { LatticeConverters, Matrix3x3, Vec3 } from '#lib/math.ts'
import {
  create_lattice_converters,
  det_3x3,
  dot,
  IDENTITY_3X3,
  inverse_3x3,
  min_image_displacement_into,
  same_values,
  subtract,
} from '#lib/math.ts'
import type { Pbc } from '#lib/structure/index.ts'
import type { TrajectoryPositionStream } from './index.ts'

// Map each atom onto a dense element-group slot so a single pass over atoms feeds every
// per-element curve. Callers reserve slot `labels.length` for the all-atom total.
export function group_atoms_by_element(elements: readonly string[]): {
  labels: string[]
  group_sizes: number[]
  atom_group: Int32Array
} {
  const labels: string[] = []
  const group_sizes: number[] = []
  const label_to_group = new Map<string, number>()
  const atom_group = Int32Array.from(elements, (label) => {
    let group = label_to_group.get(label)
    if (group === undefined) {
      group = labels.length
      label_to_group.set(label, group)
      labels.push(label)
      group_sizes.push(0)
    }
    group_sizes[group]++
    return group
  })
  return { labels, group_sizes, atom_group }
}

// Element-group slots in the order the analysis curves are reported: the all-atom total
// first, then one slot per element sorted by symbol — only for a mixture, since a lone
// species adds nothing over the total.
export const curve_slots = (labels: string[]): { label: string; slot: number }[] => {
  const slots = [{ label: `Total`, slot: labels.length }]
  if (labels.length > 1) {
    const by_label = [...labels.keys()].toSorted((left, right) =>
      labels[left].localeCompare(labels[right]),
    )
    for (const slot of by_label) slots.push({ label: labels[slot], slot })
  }
  return slots
}

// Turn per-frame Cartesian positions into a continuous unwrapped trajectory by
// accumulating minimum-image steps straight into a second flat buffer. Stays flat because
// a Vec3[][] round trip costs ~660 MB of nested arrays for a 96 MB buffer (2000 frames x
// 2000 atoms, measured), putting the 512 MB DEFAULT_POSITION_STREAM_MAX_BYTES budget out of
// reach. The kernel is still math's verified minimum-image search, over one reused scratch
// triple so the inner loop allocates nothing per atom-frame.
//
// Under a barostat each step excludes the motion of the cell itself, as if the atom's previous
// position had followed the cell. Cartesian steps add a cell length change whenever an atom
// near a face wraps but not when its neighbor doesn't, a random walk that reads as diffusion.
//
// Pass `coords_unwrapped` for coordinates that are ALREADY unwrapped (e.g. a LAMMPS dump with
// xu/yu/zu columns, which the parser flags): the minimum image convention would silently
// truncate every real displacement longer than half a cell, so only the cell's motion goes.
export function unwrap_flat_positions(
  positions: Float64Array,
  n_frames: number,
  n_atoms: number,
  lattice_matrices: (Matrix3x3 | null)[] | null,
  pbc: Pbc,
  coords_unwrapped = false,
): Float64Array {
  const unwrapped = new Float64Array(positions.length)
  // Frame 0 is the reference and is copied verbatim
  unwrapped.set(positions.subarray(0, n_atoms * 3))
  const from: Vec3 = [0, 0, 0]
  const target: Vec3 = [0, 0, 0]
  const step: Vec3 = [0, 0, 0]
  const fold_axes: Pbc = coords_unwrapped ? [false, false, false] : pbc
  const [wrap_a, wrap_b, wrap_c] = fold_axes
  // A fixed cell hands back the same matrix every frame; only NPT rebuilds the inverse.
  // Seeded from frame 0 because the loop starts at 1: without it, a null lattice at frame 1
  // has no cell to fall back on and takes the plain difference the fallback below exists to
  // avoid.
  let cached_lattice: Matrix3x3 | null = lattice_matrices?.[0] ?? null
  let converters: LatticeConverters | null = cached_lattice
    ? create_lattice_converters(cached_lattice)
    : null
  const carried = new Float64Array(n_atoms * 3)

  for (let frame_idx = 1; frame_idx < n_frames; frame_idx++) {
    const frame_lattice = lattice_matrices?.[frame_idx] ?? null
    const base = frame_idx * n_atoms * 3
    let previous = positions.subarray(base - n_atoms * 3, base)
    if (frame_lattice && frame_lattice !== cached_lattice) {
      if (cached_lattice) {
        carry_with_cell(previous, cached_lattice, frame_lattice, pbc, carried)
        previous = carried
      }
      cached_lattice = frame_lattice
      converters = create_lattice_converters(frame_lattice)
    }
    // Carry the last known cell into frames whose own lattice is missing. A null entry
    // mid-trajectory is a parse gap, not a genuinely aperiodic frame: the neighbouring
    // frames ARE wrapped, so taking the plain coordinate difference there admits a jump
    // of up to one box length, and because the unwrap accumulates it corrupts every later
    // frame too. One null cell in a 21-frame run reported MSD 445 A^2 against a true 900.
    const lattice = frame_lattice ?? cached_lattice
    if (converters && (wrap_a || wrap_b || wrap_c) && is_diagonal(converters.lattice)) {
      // min_image_displacement_into's diagonal branch with the cell hoisted out of the atom loop
      // for the common orthogonal MD box: bit-identical and ~2x faster (2000 frames x 2000
      // atoms: 206 -> 105 ms) without the per-atom scratch copies, cell-shape check and call
      const { lattice: cell, reciprocal } = converters
      const [len_a, len_b, len_c] = [cell[0][0], cell[1][1], cell[2][2]]
      const [inv_a, inv_b, inv_c] = [reciprocal[0][0], reciprocal[1][1], reciprocal[2][2]]
      for (let from_off = 0; from_off < n_atoms * 3; from_off += 3) {
        const off = base + from_off
        const prev = off - n_atoms * 3
        const frac_a = inv_a * (positions[off] - previous[from_off])
        const frac_b = inv_b * (positions[off + 1] - previous[from_off + 1])
        const frac_c = inv_c * (positions[off + 2] - previous[from_off + 2])
        // Each on its own: a sum of two finite 1e308 steps overflows to Infinity
        if (!Number.isFinite(frac_a) || !Number.isFinite(frac_b) || !Number.isFinite(frac_c))
          throw new TypeError(
            `Minimum-image displacement is non-finite: from=[${previous.subarray(from_off, from_off + 3)}], ` +
              `target=[${positions.subarray(off, off + 3)}], fractional=[${frac_a}, ${frac_b}, ${frac_c}]`,
          )
        // `+ 0` matches the positive zero min_image_displacement_into returns
        unwrapped[off] =
          unwrapped[prev] + ((wrap_a ? frac_a - Math.round(frac_a) : frac_a) * len_a + 0)
        unwrapped[off + 1] =
          unwrapped[prev + 1] + ((wrap_b ? frac_b - Math.round(frac_b) : frac_b) * len_b + 0)
        unwrapped[off + 2] =
          unwrapped[prev + 2] + ((wrap_c ? frac_c - Math.round(frac_c) : frac_c) * len_c + 0)
      }
      continue
    }
    for (let atom_idx = 0; atom_idx < n_atoms; atom_idx++) {
      const off = base + atom_idx * 3
      const prev_off = off - n_atoms * 3
      for (let axis = 0; axis < 3; axis++) {
        from[axis] = previous[atom_idx * 3 + axis]
        target[axis] = positions[off + axis]
      }
      // Plain difference only before any cell has been seen - nothing was wrapped yet
      if (lattice && converters) {
        min_image_displacement_into(from, target, lattice, converters, fold_axes, step)
      } else {
        for (let axis = 0; axis < 3; axis++) step[axis] = target[axis] - from[axis]
      }
      for (let axis = 0; axis < 3; axis++) {
        unwrapped[off + axis] = unwrapped[prev_off + axis] + step[axis]
      }
    }
  }
  return unwrapped
}

// Positions as they would be had they moved with the cell along its periodic axes. A LAMMPS tilt
// flip describes the same periodic crystal by other vectors, which moves nothing, so the old
// cell is first written in the new one's basis.
function carry_with_cell(
  positions: Float64Array,
  old_cell: Matrix3x3,
  new_cell: Matrix3x3,
  pbc: Pbc,
  out: Float64Array,
): void {
  const flip = dot(new_cell, inverse_3x3(old_cell)).map((row, axis) =>
    pbc[axis] ? row.map(Math.round) : IDENTITY_3X3[axis],
  ) as Matrix3x3
  const same_basis = Math.abs(det_3x3(flip)) === 1 ? dot(flip, old_cell) : old_cell
  const { reciprocal } = create_lattice_converters(same_basis)
  out.set(positions)
  for (const [axis, [rec_x, rec_y, rec_z]] of reciprocal.entries()) {
    if (!pbc[axis]) continue
    const [diff_x, diff_y, diff_z] = subtract(new_cell[axis], same_basis[axis])
    for (let off = 0; off < out.length; off += 3) {
      const frac =
        rec_x * positions[off] + rec_y * positions[off + 1] + rec_z * positions[off + 2]
      out[off] += frac * diff_x
      out[off + 1] += frac * diff_y
      out[off + 2] += frac * diff_z
    }
  }
}

const is_diagonal = ([[, ab, ac], [ba, , bc], [ca, cb]]: Matrix3x3): boolean =>
  ab === 0 && ac === 0 && ba === 0 && bc === 0 && ca === 0 && cb === 0

// Each buffer retains its latest unwrap. Readers can share it if the shape, cell values
// and periodic axes still match, even when the stream or its cells have been edited in place.
const unwrap_cache = new WeakMap<
  Float64Array,
  (next: TrajectoryPositionStream, axes: Pbc) => Float64Array | undefined
>()

const is_fixed_cell = (cells: (Matrix3x3 | null)[]): boolean => {
  const first = cells.find(Boolean)?.flat()
  return cells.every((cell) => !cell || (first && same_values(cell.flat(), first)))
}

// `unwrapped` is false for coordinates that were stored unwrapped. Those still lose the motion
// of a changing cell.
export const unwrapped_positions_of = (
  stream: TrajectoryPositionStream,
): { coords: Float64Array; unwrapped: boolean } => {
  const { positions, n_frames, n_atoms, lattice_matrices, coords_unwrapped, pbc } = stream
  const axes: Pbc = pbc ?? [true, true, true]
  if (!lattice_matrices || !axes.some(Boolean)) return { coords: positions, unwrapped: false }
  if (coords_unwrapped && is_fixed_cell(lattice_matrices))
    return { coords: positions, unwrapped: false }
  let coords = unwrap_cache.get(positions)?.(stream, axes)
  if (!coords) {
    if (!lattice_matrices.some(Boolean)) return { coords: positions, unwrapped: false }
    coords = unwrap_flat_positions(
      positions,
      n_frames,
      n_atoms,
      lattice_matrices,
      axes,
      coords_unwrapped,
    )
    const order = lattice_matrices.slice()
    const saved_axes = [...axes]
    const snapshots = new Map<Matrix3x3, number[]>()
    for (const cell of order)
      if (cell && !snapshots.has(cell)) snapshots.set(cell, cell.flat())
    unwrap_cache.set(positions, (next, next_axes) => {
      if (
        next.n_atoms !== n_atoms ||
        next.n_frames !== n_frames ||
        next.coords_unwrapped !== coords_unwrapped ||
        !same_values(saved_axes, next_axes) ||
        !next.lattice_matrices ||
        !same_values(order, next.lattice_matrices)
      )
        return undefined
      for (const [cell, values] of snapshots)
        for (let row = 0; row < 3; row++)
          for (let col = 0; col < 3; col++)
            if (cell[row][col] !== values[3 * row + col]) return undefined
      return coords
    })
  }
  return { coords, unwrapped: !coords_unwrapped }
}

// Layout checks every lag analysis runs before touching the buffer, prefixed with the
// analysis name so the message says who raised it
export function validate_position_stream_layout(
  stream: TrajectoryPositionStream,
  analysis_name: string,
  min_frames: number,
): void {
  const fail = analysis_fail(analysis_name)
  const { n_frames, n_atoms, positions, elements, lattice_matrices } = stream
  if (n_frames < min_frames) fail(`need at least ${min_frames} frames, got ${n_frames}`)
  if (n_atoms < 1) fail(`need at least 1 atom, got ${n_atoms}`)
  if (elements.length !== n_atoms) {
    fail(
      `got ${elements.length} element labels for ${n_atoms} atoms; atom order is the ` +
        `atom identity and must be one label per atom`,
    )
  }
  const expected_length = n_frames * n_atoms * 3
  if (positions.length !== expected_length) {
    fail(
      `positions has ${positions.length} entries but ${n_frames} frames x ${n_atoms} ` +
        `atoms x 3 requires ${expected_length}`,
    )
  }
  if (lattice_matrices && lattice_matrices.length !== n_frames) {
    fail(`got ${lattice_matrices.length} lattice matrices for ${n_frames} frames`)
  }
}

// Guard thrower that prefixes every message with the analysis raising it, so most guards
// stay on one line
export const analysis_fail =
  (analysis_name: string) =>
  (message: string): never => {
    throw new Error(`${analysis_name}: ${message}`)
  }

// Axis label of a lag axis in `time_unit` (as returned by resolve_lag_time_unit)
export const lag_axis_label = (time_unit: string): string =>
  time_unit === `frame` ? `Lag (frames)` : `Lag time (${time_unit})`

// The dt / time_unit contract shared by MSD and VACF: a run may not record a timestep, so a
// dt without a unit would mean inventing a time axis. Returns the unit to label axes with.
export function resolve_lag_time_unit(
  analysis_name: string,
  delta_time: number | undefined,
  time_unit: string | undefined,
  unit_example: string,
): string {
  if (delta_time !== undefined && (!Number.isFinite(delta_time) || delta_time <= 0)) {
    throw new Error(`${analysis_name}: dt must be positive and finite, got ${delta_time}`)
  }
  if (delta_time !== undefined && !time_unit) {
    throw new Error(
      `${analysis_name}: dt was supplied (${delta_time}) without time_unit; pass e.g. time_unit: ` +
        `'${unit_example}' so the lag axis carries real units`,
    )
  }
  // The converse: a unit without dt would label frame lags as e.g. ps and derive D / THz
  // from an implied dt of 1 unit per frame
  if (delta_time === undefined && time_unit !== undefined && time_unit !== `frame`) {
    throw new Error(
      `${analysis_name}: time_unit '${time_unit}' was supplied without dt; pass the time per ` +
        `collected frame as dt, or omit time_unit for a frame-based lag axis`,
    )
  }
  if (delta_time !== undefined && time_unit === `frame`) {
    throw new Error(
      `${analysis_name}: time_unit 'frame' cannot be combined with dt; omit dt for a ` +
        `frame-based lag axis`,
    )
  }
  return time_unit ?? `frame`
}

// Evenly spaced lags in collected frames, capped by `max_lag_fraction` of the series length
export function lag_range(
  analysis_name: string,
  n_frames: number,
  max_lag_fraction: number,
): number {
  if (!(max_lag_fraction > 0) || max_lag_fraction > 1) {
    throw new Error(
      `${analysis_name}: max_lag_fraction must be in (0, 1], got ${max_lag_fraction}`,
    )
  }
  return Math.max(1, Math.floor((n_frames - 1) * max_lag_fraction))
}

// Per-group sums over atoms and time origins of x(t) . x(t + lag), for lags 0..max_lag, of a
// flat frame-major vec3 series (velocities for the VACF, positions for the MSD). Slot
// `n_groups` is the all-atom total. `offsets` (one per component, frame-independent) is
// subtracted from every sample first (the MSD centres each coordinate on its mean).
//
// One forward FFT per PAIR of components accumulates their |X(f)|^2 into the group's power
// spectrum; one inverse FFT per group then yields the autocorrelation sums. Forward and
// inverse coincide up to 1/n_fft here because a power spectrum is real and even.
export function autocorrelation_sums(
  series: Float64Array,
  n_frames: number,
  n_atoms: number,
  atom_group: Int32Array,
  n_groups: number,
  max_lag: number,
  offsets: Float64Array | null = null,
): Float64Array[] {
  // >= n_frames + max_lag: no circular wrap reaches a kept lag, so the padded circular
  // correlation is the linear one (2 n_frames doubled the FFT for half-length lag windows)
  const n_fft = next_power_of_two(n_frames + max_lag)
  const real = new Float64Array(n_fft)
  const imaginary = new Float64Array(n_fft)
  const power = Array.from({ length: n_groups }, () => new Float64Array(n_fft))
  const frame_size = n_atoms * 3
  // Component offsets within a frame, bucketed by group, so two components of the same
  // group can share one complex transform
  const group_components = Array.from({ length: n_groups }, (): number[] => [])
  for (let atom_idx = 0; atom_idx < n_atoms; atom_idx++) {
    for (let axis = 0; axis < 3; axis++) {
      group_components[atom_group[atom_idx]].push(atom_idx * 3 + axis)
    }
  }
  for (const [group, components] of group_components.entries()) {
    const group_power = power[group]
    for (let pair_idx = 0; pair_idx < components.length; pair_idx += 2) {
      // Two real series a, b packed as z = a + i b: with Z(k) their joint transform,
      // |A(k)|^2 + |B(k)|^2 = (|Z(k)|^2 + |Z(-k)|^2) / 2, which halves the FFT count. An
      // unpaired last component leaves b = 0, where the identity reduces to |Z(k)|^2.
      const first = components[pair_idx]
      const second = pair_idx + 1 < components.length ? components[pair_idx + 1] : null
      const first_offset = offsets?.[first] ?? 0
      const second_offset = second === null ? 0 : (offsets?.[second] ?? 0)
      real.fill(0)
      imaginary.fill(0)
      for (let frame_idx = 0; frame_idx < n_frames; frame_idx++) {
        real[frame_idx] = series[frame_idx * frame_size + first] - first_offset
        if (second !== null) {
          imaginary[frame_idx] = series[frame_idx * frame_size + second] - second_offset
        }
      }
      fft_in_place(real, imaginary)
      for (let bin = 0; bin < n_fft; bin++) {
        const mirror = bin === 0 ? 0 : n_fft - bin
        group_power[bin] +=
          (real[bin] ** 2 + imaginary[bin] ** 2 + real[mirror] ** 2 + imaginary[mirror] ** 2) /
          2
      }
    }
  }
  // A lone species IS the total, so its sums are copied instead of transformed a second time
  if (n_groups > 1) {
    const total_power = new Float64Array(n_fft)
    for (const group_power of power) {
      for (let bin = 0; bin < n_fft; bin++) total_power[bin] += group_power[bin]
    }
    power.push(total_power)
  }
  const sums = power.map((group_power) => {
    imaginary.fill(0)
    fft_in_place(group_power, imaginary)
    const group_sums = new Float64Array(max_lag + 1)
    for (let lag = 0; lag <= max_lag; lag++) group_sums[lag] = group_power[lag] / n_fft
    return group_sums
  })
  if (n_groups === 1) sums.push(sums[0].slice())
  return sums
}
