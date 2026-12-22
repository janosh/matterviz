// Helper utilities for band structure and DOS data processing
import { is_plain_object } from 'svelte-widgets/utils'
import { parse_axis_label, subscript_digits } from '#lib/labels.ts'
import {
  array_extent,
  add,
  array_max,
  create_frac_to_cart,
  det_3x3,
  dot,
  euclidean_dist,
  is_finite_matrix3x3,
  min_image_displacement,
  scale as scale_vec,
  sorted_numbers,
  subtract,
} from '#lib/math.ts'
import type { Matrix3x3, Vec2, Vec3 } from '#lib/math.ts'
import type { ElectronEnergyUnit, FrequencyUnit } from './frequency-units.ts'
import {
  convert_frequencies,
  dos_density_label,
  energy_unit_text,
  EV_PER_ENERGY_UNIT,
  frequency_unit_per_thz,
  parse_electron_energy_unit,
  parse_frequency_unit,
  spectral_value_label,
} from './frequency-units.ts'
import type { KPathData } from '#lib/brillouin/types.ts'
import type { Site } from '#lib/structure/index.ts'
import { get_majority_element } from '#lib/structure/bonding.ts'
import type * as types from './types.ts'

// Fractional reciprocal coordinates are equivalent when they differ by a lattice vector.
export const are_qpoints_equivalent = (first: Vec3, second: Vec3, tolerance = 1e-6): boolean =>
  first.every((coordinate, axis) => {
    const delta = coordinate - second[axis]
    return Math.abs(delta - Math.round(delta)) < tolerance
  })

export const IMAGINARY_MODE_NOISE_THRESHOLD = 0.005 // Clamp negatives < 0.5% as noise

// Pretty-print a symmetry point symbol: Greek names (plain GAMMA or LaTeX \Gamma) become
// Greek letters and trailing digits become subscripts (S_0 and S0 both give S₀). LaTeX math
// wrapping as in phonopy's BAND_LABELS (`$\Gamma$`, `$\mathrm{X}$`, `S_{0}`) is stripped.
export function pretty_sym_point(symbol: string): string {
  if (!symbol) return ``
  return symbol
    .replaceAll(/\\mathrm\{(?<text>[^}]*)\}/g, `$<text>`)
    .replaceAll(/[${}_]/g, ``)
    .replaceAll(/\\?GAMMA/gi, `Γ`)
    .replaceAll(/\\?DELTA/gi, `Δ`)
    .replaceAll(/\\?SIGMA/gi, `Σ`)
    .replaceAll(/\\?LAMBDA/gi, `Λ`)
    .replaceAll(
      /(?<letter>\p{L})(?<num>\d+)/gu,
      (_, letter: string, num: string) => letter + subscript_digits(num),
    )
}

// One key per branch, aligned with `bs.branches`. Labels identify the same path across
// structures; a repeated labeled pair gets `#n` and unlabeled branches are keyed by
// position, so producer-specific branch names never matter.
export function branch_segment_keys(band_struct: types.BaseBandStructure): string[] {
  const seen = new Map<string, number>()
  return band_struct.branches.map((branch, branch_idx) => {
    const start_label = band_struct.qpoints[branch.start_index]?.label
    const end_label = band_struct.qpoints[branch.end_index]?.label
    if (!start_label && !end_label) return `branch:${branch_idx}`
    const key = `${start_label ?? `null`}_${end_label ?? `null`}`
    const occurrence = (seen.get(key) ?? 0) + 1
    seen.set(key, occurrence)
    return occurrence === 1 ? key : `${key}#${occurrence}`
  })
}

// Display path of a branch, e.g. `S₀ → X`, from its end q-point labels (null if unlabelled)
export const branch_path_label = (
  band_struct: types.BaseBandStructure,
  { start_index, end_index }: types.Branch,
): string | null =>
  [start_index, end_index]
    .map((idx) => pretty_sym_point(band_struct.qpoints[idx]?.label ?? ``))
    .filter(Boolean)
    .join(` → `) || null

// One normalization divisor (max, sum or integral) over all channels on a grid, e.g. both
// spins of a DOS so their relative scale survives; 1 when there is nothing to divide by
// array_max, not Math.max(...densities): DOS grids reach 1e7 points, past the argument limit
export function density_divisor(
  channels: readonly (readonly number[])[],
  freqs_or_energies: readonly number[],
  mode: types.NormalizationMode,
): number {
  const weighted_total = (weight: (idx: number) => number) =>
    channels.reduce(
      (acc, densities) => densities.reduce((sum, dens, idx) => sum + dens * weight(idx), acc),
      0,
    )
  let divisor = 0
  if (mode === `max`) divisor = Math.max(...channels.map(array_max))
  else if (mode === `sum`) divisor = weighted_total(() => 1)
  else if (mode === `integral` && freqs_or_energies.length >= 2) {
    // trapezoid, not a left-Riemann sum off x[1] - x[0]: the latter assumed a uniform grid
    // and dropped half an endpoint bin
    const weights = trapezoid_weights(freqs_or_energies)
    divisor = weighted_total((idx) => weights[idx])
  }
  // -Infinity (max over no values) and negative divisors (which flip the curve) don't normalize
  return Number.isFinite(divisor) && divisor > 0 ? divisor : 1
}

// Trapezoid quadrature weights for an arbitrary 1D grid: each point covers half the gap to
// each neighbour. Read off the SORTED grid so a descending DOS grid gets the same measure.
export function trapezoid_weights(grid: readonly number[]): number[] {
  const last = grid.length - 1
  const weights = Array<number>(grid.length).fill(0)
  if (last < 1) return weights
  // An ascending grid (nearly every DOS) is its own order: skipping the index sort gives the
  // same weights bit for bit, several times faster on a 1e6-point grid
  let ascending = true
  for (let idx = 1; idx <= last && ascending; idx++) ascending = grid[idx] >= grid[idx - 1]
  if (ascending) {
    weights[0] = (grid[1] - grid[0]) / 2
    for (let idx = 1; idx < last; idx++) weights[idx] = (grid[idx + 1] - grid[idx - 1]) / 2
    weights[last] = (grid[last] - grid[last - 1]) / 2
    return weights
  }
  const order = grid.map((_, idx) => idx).toSorted((a_idx, b_idx) => grid[a_idx] - grid[b_idx])
  for (const [pos, idx] of order.entries()) {
    const lower = grid[order[Math.max(pos - 1, 0)]]
    weights[idx] = (grid[order[Math.min(pos + 1, last)]] - lower) / 2
  }
  return weights
}

// One ±4σ-windowed Gaussian local average Σ K·y / Σ K (contribution < 0.01% beyond). On
// ordered grids the window only moves forward, so two pointers bound the inner loop at O(n·w)
// not O(n²).
function gaussian_pass(
  grid: readonly number[],
  values: ArrayLike<number>,
  sigma: number,
  measure?: readonly number[], // display smoothing uses an ascending grid and quadrature weights
): number[] {
  const n_pts = grid.length
  const out = Array<number>(n_pts)
  const cutoff = 4 * sigma
  const inv_two_sigma_sq = 1 / (2 * sigma ** 2)
  // Divide by σ first if squaring a distance or inverting the variance could overflow.
  const scale_first = !Number.isFinite(cutoff ** 2) || !Number.isFinite(inv_two_sigma_sq)
  const ascending =
    measure !== undefined || grid.every((value, idx) => idx === 0 || value >= grid[idx - 1])
  const descending =
    !ascending && grid.every((value, idx) => idx === 0 || value <= grid[idx - 1])

  let window_start = 0
  let window_end = 0
  for (let idx = 0; idx < n_pts; idx++) {
    const center = grid[idx]
    if (ascending) {
      while (window_start < n_pts && center - grid[window_start] > cutoff) window_start++
      while (window_end < n_pts && grid[window_end] - center <= cutoff) window_end++
    } else if (descending) {
      while (window_start < n_pts && grid[window_start] - center > cutoff) window_start++
      while (window_end < n_pts && center - grid[window_end] <= cutoff) window_end++
    } else window_end = n_pts

    let sum = 0
    let kernel_sum = 0
    for (let jdx = window_start; jdx < window_end; jdx++) {
      const delta = center - grid[jdx]
      // Exact bounds on ordered grids; the fallback range is the whole array
      if (Math.abs(delta) > cutoff || (measure && !Number.isFinite(values[jdx]))) continue
      const exponent = scale_first
        ? -0.5 * (delta / sigma) ** 2
        : -(delta ** 2) * inv_two_sigma_sq
      const kernel = (measure ? measure[jdx] : 1) * Math.exp(exponent)
      sum += values[jdx] * kernel
      kernel_sum += kernel
    }
    // A window with no finite samples or no measure yields 0/0 (NaN).
    out[idx] = sum / kernel_sum
  }
  return out
}

// Count and bound usable samples before allocating any per-point storage.
// Dense smoothing never needs the sorted indices.
function finite_grid(grid: readonly number[]) {
  let [min, max] = [Infinity, -Infinity]
  let ascending = true
  let count = 0
  for (const value of grid) {
    if (!Number.isFinite(value)) continue
    count++
    if (value < min) min = value
    if (value < max) ascending = false
    else max = value
  }
  function sorted_indices() {
    const indices: number[] = []
    for (let idx = 0; idx < grid.length; idx++) {
      if (Number.isFinite(grid[idx])) indices.push(idx)
    }
    if (!ascending) indices.sort((lhs, rhs) => grid[lhs] - grid[rhs])
    return indices
  }
  return { count, min, max, ascending, sorted_indices }
}

// Display width of a spectral density's smoothing as a share of the frequency span drawn: about
// a pixel on a 300 to 600px axis, so it removes only detail finer than the plot can draw
export const DISPLAY_BROADENING = 1 / 300

// A spectral density sampled finer than a plot draws (a tetrahedron DOS on a 0.01 eV grid, a
// q-mesh α²F's comb of mode peaks) reads as a filled band. This draws it at a width's
// resolution: the Gaussian local average Σ y·w·K / Σ w·K over the trapezoid measure w, which
// keeps a constant exact (no droop where an energy window cuts a band), the area to rounding,
// and the curve as given where the width is under its sampling. A grid with more than 8
// samples per width is first averaged onto bins of width / 4, so the cost stays O(n); the
// curves then come on that bin grid, the same for every curve over one grid. Non-finite
// samples count as missing.
export function display_smoother(
  grid: readonly number[],
  width: number,
): { x: number[]; smooth: (values: readonly number[]) => number[] } {
  const { count, min, max, ascending, sorted_indices } = finite_grid(grid)
  if (!(width > 0) || count < 3 || !(max > min)) {
    return { x: [...grid], smooth: (values) => [...values] }
  }
  const span = max - min
  // A single bin has zero trapezoid weight. Keep at least two centers in range,
  // even when a narrow DOS shares a much wider axis.
  const bin_width = Math.min(width / 4, span / 2)
  if (span / (count - 1) < bin_width / 2) {
    const n_bins = Math.ceil(span / bin_width)
    const centers = Array.from({ length: n_bins }, (_, bin) =>
      Math.min(max, min + (bin + 0.5) * bin_width),
    )
    const measure = trapezoid_weights(centers)
    // One bin index per grid point, shared across channels. −1 marks a missing x.
    const bins = new Int32Array(grid.length)
    for (let idx = 0; idx < grid.length; idx++) {
      const coord = grid[idx]
      bins[idx] = Number.isFinite(coord)
        ? Math.min(n_bins - 1, Math.floor((coord - min) / bin_width))
        : -1
    }
    const smooth = (values: readonly number[]) => {
      const means = new Float64Array(n_bins)
      const counts = new Uint32Array(n_bins)
      for (let idx = 0; idx < bins.length; idx++) {
        const value = values[idx]
        const bin = bins[idx]
        if (bin < 0 || !Number.isFinite(value)) continue
        means[bin] += value
        counts[bin]++
      }
      // Empty bins become NaN, which the kernel skips like any other missing sample.
      for (let bin = 0; bin < n_bins; bin++) means[bin] /= counts[bin]
      return gaussian_pass(centers, means, width, measure)
    }
    return { x: centers, smooth }
  }
  // With no missing grid points, restore the input order after smoothing.
  const complete = count === grid.length
  const order = complete && ascending ? null : sorted_indices()
  const sorted_grid = order ? order.map((idx) => grid[idx]) : [...grid]
  const measure = trapezoid_weights(sorted_grid)
  const smooth = (values: readonly number[]) => {
    const sorted = order ? order.map((idx) => values[idx]) : values
    const out = gaussian_pass(sorted_grid, sorted, width, measure)
    if (!order || !complete) return out
    const ordered = Array<number>(grid.length)
    order.forEach((idx, pos) => (ordered[idx] = out[pos]))
    return ordered
  }
  return { x: order && complete ? [...grid] : sorted_grid, smooth }
}

// A curve read off `grid` (ascending) by linear interpolation between its own samples, null
// outside their range. A grid value that is one of the curve's samples takes that sample's
// y as is. The curve's x may come in any order; its samples at non-finite x are left out.
function resample_curve(
  { x, y }: { x: readonly number[]; y: readonly number[] },
  grid: readonly number[],
): (number | null)[] {
  const order = finite_grid(x).sorted_indices()
  const last = order.length - 1
  if (last < 0) return grid.map(() => null)
  let pos = 0 // the last sample at or below the grid value, which only moves forward
  return grid.map((value) => {
    if (value < x[order[0]] || value > x[order[last]]) return null
    while (pos < last && x[order[pos + 1]] <= value) pos++
    const lower = order[pos]
    if (x[lower] === value) return y[lower]
    const upper = order[pos + 1] // exists: the last sample is an exact hit or out of range
    return y[lower] + ((value - x[lower]) / (x[upper] - x[lower])) * (y[upper] - y[lower])
  })
}

// Running sums of curves drawn stacked: `cumulative[idx]` is curves 0 to idx summed, on the
// one grid `x`. Curves that share a grid (the same x values in the same order) add sample by
// sample on it. Curves on different grids, of equal length or not, are first read off the
// sorted union of their grids (see resample_curve), so that densities add at one x and each
// curve passes through all its own samples. Beyond its own range a curve adds nothing: where
// it starts or ends on a nonzero density inside the union, that x comes twice, the curve at 0
// on the copy facing outward, so lines drawn through the sums step there instead of sloping
// across the gap to the next grid point.
export function stack_curves(
  curves: readonly { x: readonly number[]; y: readonly number[] }[],
): { x: number[]; cumulative: number[][] } {
  if (curves.length === 0) return { x: [], cumulative: [] }
  const [{ x: first_x }] = curves
  // Object.is so a grid with a NaN still equals itself
  const shares_grid = curves.every(
    ({ x }) =>
      x === first_x ||
      (x.length === first_x.length &&
        x.every((value, idx) => value === first_x[idx] || Object.is(value, first_x[idx]))),
  )
  let grid: number[]
  let on_grid: (readonly number[])[]
  if (shares_grid) {
    grid = [...first_x]
    on_grid = curves.map(({ y }) => y)
  } else {
    const finite = curves.flatMap(({ x }) => x.filter(Number.isFinite))
    // A typed array sorts numerically.
    const sorted = Float64Array.from(finite)
    sorted.sort()
    grid = []
    for (const value of sorted) if (value !== grid.at(-1)) grid.push(value)
    const sampled = curves.map((curve) => resample_curve(curve, grid))
    // A nonzero sample with exactly one absent neighbour marks a step inside the grid.
    // A lone sample has two absent neighbours and keeps its value on both sides.
    const edge = (row: (number | null)[], idx: number) =>
      Number(row[idx + 1] == null) - Number(row[idx - 1] == null)
    const steps = grid.map(
      (_, idx) =>
        idx > 0 &&
        idx + 1 < grid.length &&
        sampled.some((row) => row[idx] != null && row[idx] !== 0 && edge(row, idx)),
    )
    grid = grid.flatMap((value, idx) => (steps[idx] ? [value, value] : [value]))
    on_grid = sampled.map((row) =>
      row.flatMap((density, idx) => {
        const value = density ?? 0
        if (!steps[idx]) return [value]
        const side = value === 0 ? 0 : edge(row, idx)
        return [side < 0 ? 0 : value, side > 0 ? 0 : value]
      }),
    )
  }
  const cumulative: number[][] = []
  for (const [curve_idx, densities] of on_grid.entries()) {
    const below = cumulative[curve_idx - 1]
    cumulative.push(
      below ? densities.map((density, idx) => density + below[idx]) : [...densities],
    )
  }
  return { x: grid, cumulative }
}

// Nadaraya-Watson Gaussian smoother Σ w·y / Σ w for a scattered (x, y) series: it estimates a
// FUNCTION, not a density, so it is exact on constants with no end droop.
export const gaussian_kernel_smooth = (
  x_values: number[],
  y_values: number[],
  sigma: number,
): number[] => (sigma <= 0 ? y_values : gaussian_pass(x_values, y_values, sigma))

// Type guards for pymatgen qpoint formats
const is_vec3 = (val: unknown): val is Vec3 =>
  Array.isArray(val) && val.length >= 3 && val.slice(0, 3).every(Number.isFinite)

const is_kpoint = (val: unknown): val is { frac_coords: Vec3; label?: string | null } =>
  val !== null && typeof val === `object` && `frac_coords` in val && is_vec3(val.frac_coords)

const is_filled_array = (val: unknown): val is unknown[] =>
  Array.isArray(val) && val.length > 0

const has_pymatgen_marker = (obj: Record<string, unknown>): boolean =>
  typeof obj[`@class`] === `string` || typeof obj[`@module`] === `string`

// pymatgen markers, or pymatgen-style qpoints (phonon) or kpoints (electronic) without branches
const is_pymatgen_format = (obj: Record<string, unknown>): boolean => {
  const points = obj.qpoints ?? obj.kpoints
  if (has_pymatgen_marker(obj)) return true
  if (!is_filled_array(points) || Array.isArray(obj.branches)) return false
  return is_vec3(points[0]) || is_kpoint(points[0])
}

// Extract frac_coords/label from pymatgen qpoint, matching label from labels_dict if needed.
// `label_entries` is Object.entries(labels_dict), hoisted by the caller since it is the same
// for every qpoint.
const parse_qpoint = (qpt: unknown, label_entries: [string, Vec3][]): types.QPoint | null => {
  const frac_coords = is_vec3(qpt)
    ? ([qpt[0], qpt[1], qpt[2]] as Vec3)
    : is_kpoint(qpt)
      ? qpt.frac_coords
      : null
  if (!frac_coords) return null

  const label =
    ((is_kpoint(qpt) && typeof qpt.label === `string` && qpt.label) ||
      label_entries.find(([, value_c]) => euclidean_dist(frac_coords, value_c) < 1e-4)?.[0]) ??
    null
  return { label, frac_coords }
}

// Extract both spin channels from pymatgen spin-keyed data.
// Returns { up: T, down: T | null } where down is null for non-spin-polarized data.
export function extract_spin_channels<T>(data: unknown): { up: T; down: T | null } | null {
  if (Array.isArray(data)) return { up: data as T, down: null }
  if (!data || typeof data !== `object`) return null

  const record = data as Record<string, T>
  // pymatgen spin keys: `1`/`Spin.up`, `-1`/`Spin.down`
  const up_key = [`1`, `Spin.up`].find((key) => key in record)
  const down_key = [`-1`, `Spin.down`].find((key) => key in record)
  // No spin-up key: do not fall back to Object.keys()[0] (could be spin-down)
  if (up_key === undefined) return null
  return { up: record[up_key], down: down_key !== undefined ? record[down_key] : null }
}

// Scaled so the result always includes 2π. Whether the file's does follows from its structure
// (det B · det A is 1 without, (2π)³ ≈ 248 with), since pymatgen's `lattice_rec` lacks it when
// read from phonopy; without a structure, `lattice_rec` counts as having it and
// phonopy/atomate2's `recip_lattice` as not. A pymatgen-shaped band structure lacking both cannot
// measure its k-path: a named, fixable input defect, so it throws (Bands shows the message)
// where an unrecognised shape gives null.
const read_recip_lattice = (pmg: Record<string, unknown>): Matrix3x3 => {
  const lattice = [pmg.lattice_rec, pmg.recip_lattice].find(is_plain_object)
  const matrix = lattice?.matrix
  if (is_finite_matrix3x3(matrix)) {
    const cell = (pmg.structure as { lattice?: { matrix?: unknown } } | undefined)?.lattice
      ?.matrix
    const has_two_pi = is_finite_matrix3x3(cell)
      ? Math.abs(det_3x3(matrix) * det_3x3(cell)) > (2 * Math.PI) ** 1.5
      : is_plain_object(pmg.lattice_rec)
    const scale = has_two_pi ? 1 : 2 * Math.PI
    return matrix.map((row) => row.map((val) => val * scale)) as Matrix3x3
  }
  throw new Error(
    `pymatgen band structure needs a finite 3x3 reciprocal lattice under 'lattice_rec.matrix' (or 'recip_lattice.matrix') to measure k-path distances; got keys [${Object.keys(pmg).join(`, `)}]`,
  )
}

// Converter of raw band values in their `declared` unit to the stored one: THz for phonons, eV
// for electronic energies (E_F and DOS energies too). Null for an unrecognised unit or electronic
// energies declared as a frequency (THz, cm^-1): a malformed input. `unit: null` counts as
// undeclared; undeclared phonon bands are THz, or cm^-1 in the frequencies_cm layout.
const band_unit_converter = (
  declared: unknown,
  type: types.BandStructureType,
  in_cm = false,
): ((values: number[]) => number[]) | null => {
  const data_unit = type === `electronic` ? `eV` : `THz`
  const source_unit =
    declared == null ? (in_cm ? `cm^-1` : data_unit) : parse_frequency_unit(declared)
  if (!source_unit) return null
  if (type === `electronic` && (source_unit === `THz` || source_unit === `cm^-1`)) return null
  return (values) => convert_frequencies(values, data_unit, source_unit)
}

// Convert pymatgen bands while retaining their physical type and reference energy.
function convert_pymatgen_band_structure(
  pmg: Record<string, unknown>,
): types.BaseBandStructure | null {
  const raw_qpts = pmg.qpoints ?? pmg.kpoints // phonon or electronic
  // bands as spin-keyed dict {1: [[...]]} or plain 2D array, else phonon frequencies_cm
  const spin_channels = extract_spin_channels<number[][]>(pmg.bands)
  let raw_bands = spin_channels?.up ?? null
  let raw_spin_down_bands = spin_channels?.down ?? null
  const has_frequencies_cm = Array.isArray(pmg.frequencies_cm)
  if (!raw_bands && has_frequencies_cm) {
    // Phonon format: frequencies_cm is [n_qpoints x n_branches] - needs transpose
    const freqs = pmg.frequencies_cm as number[][]
    if (freqs.length > 0 && Array.isArray(freqs[0])) {
      raw_bands = Array.from({ length: freqs[0].length }, (_, band_idx) =>
        freqs.map((qpt_freqs) => qpt_freqs[band_idx]),
      )
      raw_spin_down_bands = null
    }
  }

  const labels_dict = pmg.labels_dict as Record<string, Vec3> | undefined
  // electronic pymatgen bands carry no `unit`
  const type = is_electronic_band_struct(pmg) ? `electronic` : `phonon`
  const to_data_unit = band_unit_converter(pmg.unit, type, has_frequencies_cm)
  if (!to_data_unit) return null

  if (!is_filled_array(raw_qpts) || !is_filled_array(raw_bands)) return null
  const label_entries = Object.entries(labels_dict ?? {})
  // a dropped q-point would shift every later band value onto the wrong k
  const qpoints = raw_qpts.map((qpoint, idx) => {
    const parsed = parse_qpoint(qpoint, label_entries)
    if (parsed) return parsed
    throw new Error(
      `q-point ${idx} of ${raw_qpts.length} is not a 3-vector or k-point: ${JSON.stringify(qpoint)}`,
    )
  })
  assert_band_lengths(raw_bands, qpoints.length)
  if (raw_spin_down_bands)
    assert_band_lengths(raw_spin_down_bands, qpoints.length, raw_bands.length)

  // Step lengths are Cartesian reciprocal-space distances |Mᵀ·Δq| (like pymatgen/phonopy);
  // a fractional metric would distort every non-cubic path. Transpose once, not per step.
  const recip_lattice = read_recip_lattice(pmg)
  const frac_to_cart = create_frac_to_cart(recip_lattice)
  const steps = qpoints
    .slice(1)
    .map((qpoint, idx) =>
      Math.hypot(...frac_to_cart(subtract(qpoint.frac_coords, qpoints[idx].frac_coords))),
    )
  // pymatgen's (electronic) or matterviz-python's (phonopy) branches, if valid
  let branches = (Array.isArray(pmg.branches) ? (pmg.branches as types.Branch[]) : []).filter(
    (branch) => is_valid_branch(branch, qpoints.length),
  )
  // A branch names its ends (`X-Γ`). labels_dict, one point per label, misses a label that
  // recurs at other coordinates (phonopy `Γ X | X' Γ`), so unlabelled ends take these.
  for (const { start_index, end_index, name } of branches) {
    const end_labels = name.split(`-`)
    if (end_labels.length !== 2) continue
    for (const [pos, q_idx] of [start_index, end_index].entries()) {
      const label = end_labels[pos]
      if (label && label !== `?`) qpoints[q_idx].label ??= label
    }
  }
  // Indices of q-points starting a new segment: like pymatgen, a step between two labelled
  // q-points is a boundary (a `Z|X` jump or a junction duplicate `X, X`), as is a branch
  // starting right after the previous one ends (phonopy's disconnected paths, labelled or
  // not). Step size is no signal: in anisotropic cells every step of a long segment can
  // exceed any median multiple.
  const disc_set = new Set([
    ...steps.flatMap((_step, idx) =>
      qpoints[idx].label && qpoints[idx + 1].label ? [idx + 1] : [],
    ),
    ...branches.flatMap(({ start_index }, idx) =>
      idx > 0 && start_index === branches[idx - 1].end_index + 1 ? [start_index] : [],
    ),
  ])

  // Cumulative distance, not advanced across discontinuities
  const distance = [0]
  for (const [idx, step] of steps.entries()) {
    distance.push(disc_set.has(idx + 1) ? distance[idx] : distance[idx] + step)
  }

  // No valid branches is the normal case, not a degraded one: pymatgen's phonon band
  // structures never serialise `branches` (only the electronic one does), so infer them.
  if (branches.length === 0) {
    // Branch boundaries are the path ends and every labeled q-point (Bands only draws tick
    // labels at branch ends, so a label mid-branch would vanish), so both sides of every jump.
    // The jump itself (the two-point span ending on a discontinuity index) is not a branch.
    const boundaries = sorted_numbers(
      new Set([
        0,
        ...qpoints.flatMap((qpoint, idx) => (qpoint.label ? [idx] : [])),
        qpoints.length - 1,
      ]),
    )
    branches = boundaries.slice(1).flatMap((end_index, idx) => {
      const start_index = boundaries[idx]
      if (disc_set.has(end_index)) return []
      const name = [start_index, end_index]
        .map((q_idx) => qpoints[q_idx].label ?? `?`)
        .join(`-`)
      return [{ start_index, end_index, name }]
    })
  }

  return {
    type,
    ...(typeof pmg.efermi === `number` && { efermi: to_data_unit([pmg.efermi])[0] }),
    qpoints,
    recip_lattice,
    branches,
    distance,
    bands: raw_bands.map(to_data_unit),
    spin_down_bands: raw_spin_down_bands?.map(to_data_unit),
    nb_bands: raw_bands.length,
    labels_dict: labels_dict ?? {},
    ...(typeof pmg.has_nac === `boolean` && { has_nac: pmg.has_nac }),
    ...(typeof pmg.has_imaginary_modes === `boolean` && {
      has_imaginary_modes: pmg.has_imaginary_modes,
    }),
  }
}

// Positive form, so NaN indices fail too
const is_valid_branch = ({ start_index, end_index }: types.Branch, n_qpts: number): boolean =>
  typeof start_index === `number` &&
  typeof end_index === `number` &&
  start_index >= 0 &&
  start_index <= end_index &&
  end_index < n_qpts

// Throws naming the first band (or spin-down band) whose length is not the q-point count, or a
// spin-down channel whose band count differs from the spin-up one
const assert_band_lengths = (bands: unknown, n_qpts: number, n_up_bands?: number): void => {
  const kind = n_up_bands === undefined ? `band` : `spin-down band`
  if (!Array.isArray(bands) || (n_up_bands !== undefined && bands.length !== n_up_bands))
    throw new Error(
      `spin-down channel has ${Array.isArray(bands) ? bands.length : typeof bands} bands, expected ${n_up_bands}`,
    )
  const bad_idx = bands.findIndex((band) => !Array.isArray(band) || band.length !== n_qpts)
  if (bad_idx === -1) return
  const band = bands[bad_idx]
  const got = Array.isArray(band) ? `${band.length} values` : JSON.stringify(band)
  throw new Error(
    `${kind} ${bad_idx} of ${bands.length} has ${got}, expected one per q-point (${n_qpts})`,
  )
}

// Returns null for shapes that are not a band structure at all. A band-structure-shaped input
// whose parts disagree (unparsable q-point, band or distance length != q-point count, branch
// out of range, missing pymatgen reciprocal lattice) throws an Error naming the mismatch.
export function normalize_band_structure(
  band_struct: unknown,
): types.BaseBandStructure | null {
  if (!is_plain_object(band_struct)) return null
  if (is_pymatgen_format(band_struct)) {
    return convert_pymatgen_band_structure(band_struct)
  }

  const { qpoints, branches, bands, distance } =
    band_struct as Partial<types.BaseBandStructure>
  if (
    !Array.isArray(qpoints) ||
    !Array.isArray(branches) ||
    !Array.isArray(bands) ||
    !Array.isArray(distance)
  )
    return null

  const n_qpts = qpoints.length
  if (n_qpts === 0 || bands.length === 0) return null
  if (distance.length !== n_qpts)
    throw new Error(
      `distance has ${distance.length} values, expected one per q-point (${n_qpts})`,
    )
  assert_band_lengths(bands, n_qpts)
  const { spin_down_bands } = band_struct
  if (spin_down_bands != null) assert_band_lengths(spin_down_bands, n_qpts, bands.length)
  // findIndex: a falsy malformed entry (0, false, ``) must not read as "none found"
  const bad_idx = branches.findIndex((branch) => !is_valid_branch(branch, n_qpts))
  if (bad_idx !== -1)
    throw new Error(
      `branch ${JSON.stringify(branches[bad_idx])} is out of range for ${n_qpts} q-points`,
    )
  const type = is_electronic_band_struct(band_struct) ? `electronic` : `phonon`
  const to_data_unit = band_unit_converter(band_struct.unit, type)
  if (!to_data_unit) return null

  // Fill the defaults (labels_dict/nb_bands) not covered above so the cast below is sound;
  // `unit` is dropped once applied, so normalizing again does not convert twice
  const { unit: _applied, spin_down_bands: _down, ...rest } = band_struct
  return {
    ...rest,
    type,
    ...(typeof rest.efermi === `number` && { efermi: to_data_unit([rest.efermi])[0] }),
    bands: bands.map(to_data_unit),
    ...(spin_down_bands != null && {
      spin_down_bands: (spin_down_bands as number[][]).map(to_data_unit),
    }),
    nb_bands: typeof rest.nb_bands === `number` ? rest.nb_bands : bands.length,
    labels_dict: rest.labels_dict ?? {},
  } as unknown as types.BaseBandStructure
}

// Electronic DOS in eV (null for a malformed `unit`), or kept as given when `energy_unit` is
// null: an already-normalized DOS whose source named no unit stays unknown, never becomes eV.
// `unit` is a producer's declared unit (undeclared: eV, pymatgen's), `energy_unit` the field an
// ElectronicDos carries; one input may hold only one of them. Spin-polarized when the input says
// so, else when a same-length spin-down channel exists, only then keeping that channel.
const electronic_dos = (
  energies: number[],
  densities: number[],
  spin_down: unknown,
  opts: { spin_polarized?: boolean; efermi?: number; unit?: unknown; energy_unit?: unknown },
): types.ElectronicDos | null => {
  let [scale, energy_unit]: [number, ElectronEnergyUnit | null] = [1, `eV`] // eV per unit
  if (opts.energy_unit === undefined) {
    const to_ev = band_unit_converter(opts.unit, `electronic`)
    if (!to_ev) return null
    ;[scale] = to_ev([1])
  } else if (opts.unit !== undefined) {
    throw new Error(
      `DOS declares both unit ${JSON.stringify(opts.unit)} and energy_unit ${JSON.stringify(opts.energy_unit)}`,
    )
  } else {
    energy_unit = parse_electron_energy_unit(opts.energy_unit)
    if (energy_unit) scale = EV_PER_ENERGY_UNIT[energy_unit]
  }
  // g(E) is per unit energy, so the Jacobian keeps ∫g dE through the conversion to eV
  const per_ev = (values: number[]) => values.map((density) => density / scale)
  const down = Array.isArray(spin_down) ? (spin_down as number[]) : null
  const spin_polarized = opts.spin_polarized ?? down?.length === densities.length
  return {
    type: `electronic`,
    energy_unit: energy_unit && `eV`,
    energies: energies.map((energy) => energy * scale),
    densities: per_ev(densities),
    spin_down_densities: spin_polarized && down ? per_ev(down) : undefined,
    spin_polarized,
    ...(opts.efermi !== undefined && { efermi: opts.efermi * scale }),
  }
}

// Validate and normalize a DOS object. Phonon frequencies are normalized to THz so
// Dos.svelte can safely treat its default axis unit as THz.
export function normalize_dos(dos: unknown): types.DosData | null {
  if (!is_plain_object(dos)) return null

  const { frequencies, energies, spin_polarized } = dos
  // densities as an array or pymatgen's spin-keyed {1: [...], -1: [...]} / {"Spin.up": [...]}
  const spin_channels = extract_spin_channels<number[]>(dos.densities)
  const densities = spin_channels?.up
  if (!Array.isArray(densities)) return null
  // an already-normalized DosData carries spin-down as its own field
  const spin_down_densities = spin_channels?.down ?? dos.spin_down_densities ?? null

  if (Array.isArray(frequencies)) {
    if (frequencies.length !== densities.length) return null
    const declared_unit = dos.frequency_unit ?? dos.unit
    const source_unit = declared_unit == null ? `THz` : parse_frequency_unit(declared_unit)
    if (!source_unit) return null
    // g(ν) is per unit frequency, so the Jacobian keeps ∫g dν through the conversion to THz
    const per_thz = frequency_unit_per_thz(source_unit)
    return {
      type: `phonon`,
      frequencies: (frequencies as number[]).map((frequency) => frequency / per_thz),
      densities: densities.map((density) => density * per_thz),
    }
  }

  if (Array.isArray(energies)) {
    if (energies.length !== densities.length) return null
    return electronic_dos(energies as number[], densities, spin_down_densities, {
      spin_polarized: spin_polarized as boolean | undefined,
      efermi: typeof dos.efermi === `number` ? dos.efermi : undefined,
      unit: dos.unit,
      energy_unit: dos.energy_unit,
    })
  }

  if (has_pymatgen_marker(dos))
    console.warn(
      `pymatgen DOS without a 'frequencies' (phonon) or 'energies' (electronic) array`,
    )
  return null
}

// Fractional k-point -> Cartesian reciprocal coordinates (the lattice should carry the 2π
// factor to match the rendered BZ), by default folded into the first (Wigner-Seitz) BZ so
// the point lands inside the rendered zone. Folding in Cartesian space (vs per-axis on the
// fractional coords, which only yields the parallelepiped cell) handles non-orthogonal
// lattices and preserves path continuity: points already inside the zone are left untouched.
export function frac_k_to_cartesian(
  frac_coords: Vec3,
  recip_lattice_matrix: Matrix3x3,
  wrap_to_bz = true,
): Vec3 {
  // k = Σ f_i b_i, i.e. Bᵀ·f with the b_i as rows of B
  const cart = create_frac_to_cart(recip_lattice_matrix)(frac_coords)
  return wrap_to_bz ? fold_to_first_bz(cart, recip_lattice_matrix) : cart
}

// Relative tolerance on |k|² for two periodic images tying on a zone face. pymatgen stores
// fractional k to 8 decimals (error ≤ 5e-9 per coordinate), leaving on-face points up to ~1e-8
// relative outside the face: an absolute 1e-9 on |k|² flipped whole branches to the opposite
// face. 1e-6 clears that storage noise 100x and is still far below any genuine image gap.
const BZ_TIE_RTOL = 1e-6

// Extract k-path points from band structure and convert to reciprocal space coordinates
// Accepts a reciprocal lattice matrix (should include 2π factor for consistency with BZ)
// Optionally wraps fractional coordinates to first BZ (default: true)
export function extract_k_path_points(
  band_struct: types.BaseBandStructure,
  recip_lattice_matrix: Matrix3x3,
  { wrap_to_bz = true }: { wrap_to_bz?: boolean } = {},
): Vec3[] {
  if (!is_finite_matrix3x3(recip_lattice_matrix))
    throw new Error(`reciprocal_lattice_matrix must be a finite 3×3 matrix`)

  const points = band_struct.qpoints.map(({ frac_coords }) =>
    frac_k_to_cartesian(frac_coords, recip_lattice_matrix, false),
  )
  if (!wrap_to_bz) return points
  // Fold each branch as a unit, by the lattice vector that folds its midpoint: per-point folding
  // sends points on a zone face (stored to 8 decimals, so ~1e-8 off it) to alternating faces,
  // drawing chords across the zone. A branch continuing from the previous one (shared end
  // point) keeps the previous shift only while that still puts its midpoint at a nearest image
  // (a zone-face tie), so the shared point has one position; otherwise the inherited shift would
  // push the whole branch out of the zone.
  const folded = points.map((point) => fold_to_first_bz(point, recip_lattice_matrix))
  let [prev_end, shift]: [number, Vec3] = [-1, [0, 0, 0]]
  for (const { start_index, end_index } of band_struct.branches) {
    const mid = scale_vec(add(points[start_index], points[end_index]), 0.5)
    const mid_folded = fold_to_first_bz(mid, recip_lattice_matrix)
    const mid_shifted = add(mid, shift)
    const keeps_shift =
      start_index === prev_end &&
      dot(mid_shifted, mid_shifted) <= dot(mid_folded, mid_folded) * (1 + BZ_TIE_RTOL)
    if (!keeps_shift) shift = subtract(mid_folded, mid)
    for (let idx = start_index; idx <= end_index; idx++) folded[idx] = add(points[idx], shift)
    prev_end = end_index
  }
  return folded
}

// BrillouinZone's `k_path`: Cartesian points, labels and the branches Bands plots, so the zone
// draws the plotted path and never bridges a jump (U|K)
export const band_k_path = (
  band_struct: types.BaseBandStructure,
  recip_lattice_matrix: Matrix3x3,
): KPathData => ({
  points: extract_k_path_points(band_struct, recip_lattice_matrix),
  labels: band_struct.qpoints.map(({ label }) => (label ? pretty_sym_point(label) : null)),
  branches: band_struct.branches.map(({ start_index, end_index }): Vec2 => [
    start_index,
    end_index,
  ]),
})

// Fold a Cartesian reciprocal-space point into the first (Wigner-Seitz) Brillouin zone: its
// periodic image with the smallest norm, i.e. its minimum image from Γ. Ties keep the point
// itself, so a high-symmetry point on a zone face stays on its own face.
function fold_to_first_bz(cart: Vec3, recip: Matrix3x3): Vec3 {
  const image = min_image_displacement([0, 0, 0], cart, recip)
  return dot(image, image) < dot(cart, cart) * (1 - BZ_TIE_RTOL) ? image : cart
}

// Branches that have a plot x-range, paired with it and its key (Bands.svelte's x_positions
// output)
export const plotted_branches = (
  band_struct: types.BaseBandStructure,
  x_positions: Record<string, Vec2>,
): [types.Branch, Vec2, string][] => {
  const segment_keys = branch_segment_keys(band_struct)
  return band_struct.branches.flatMap((branch, branch_idx) => {
    const key = segment_keys[branch_idx]
    const range = x_positions[key]
    return range ? [[branch, range, key] as [types.Branch, Vec2, string]] : []
  })
}

// Plot x of a q-point on a plotted branch with x-range [x_start, x_end]: the band lines'
// vertices, ribbons and crossings
export const branch_x = (
  { distance }: types.BaseBandStructure,
  { start_index, end_index }: types.Branch,
  [x_start, x_end]: Vec2,
  qpoint_idx: number,
): number => {
  const span = distance[end_index] - distance[start_index]
  if (span === 0) return x_start // zero-length segment
  return x_start + ((distance[qpoint_idx] - distance[start_index]) / span) * (x_end - x_start)
}

// Rescaled x-position of a q-point index along the band plot path. Inverse of
// find_qpoint_at_rescaled_x, used to highlight a q-point hovered in the Brillouin zone.
// Returns null if the index doesn't fall on a plotted branch.
export function qpoint_x_position(
  band_struct: types.BaseBandStructure,
  qpoint_index: number,
  x_positions: Record<string, Vec2>,
): number | null {
  for (const [branch, range] of plotted_branches(band_struct, x_positions)) {
    if (qpoint_index >= branch.start_index && qpoint_index <= branch.end_index)
      return branch_x(band_struct, branch, range, qpoint_index)
  }
  return null
}

// The spin channels a band plot draws: a channel selection needs a spin-down channel to pick
// from, otherwise `down_only` would draw nothing (and unmount the plot with the control that
// could switch it back), so unpolarized bands always overlay
export const resolve_spin_mode = (
  mode: types.BandsSpinMode,
  has_spin_down: boolean,
): `overlay` | `up_only` | `down_only` =>
  has_spin_down && (mode === `up_only` || mode === `down_only`) ? mode : `overlay`

// Bands' line colours, also ElectronicStructure's crossing dots and muted lines
export const BANDS_CSS_COLORS = {
  fermi: `var(--bands-fermi-line-color, light-dark(#e74c3c, #ff6b6b))`,
  reference: `var(--bands-reference-line-color, light-dark(#d48860, #c47850))`,
  muted: `var(--bands-muted-color, light-dark(#b9c2d0, #48566c))`,
} as const

const is_per_mode_style = (
  kwargs: types.LineKwargs,
): kwargs is { acoustic?: types.BandLineStyle; optical?: types.BandLineStyle } =>
  `acoustic` in kwargs || `optical` in kwargs
// One band line: its band, spin channel, mode and structure label
export type BandLine = [
  band_idx: number,
  spin: `up` | `down`,
  is_acoustic: boolean,
  structure: string,
]
// The caller's style for one band line: per band and spin, per acoustic/optical mode, or shared
export const band_line_style = (
  kwargs: types.LineKwargs,
  ...[band_idx, spin, is_acoustic, structure]: BandLine
): types.BandLineStyle => {
  if (typeof kwargs === `function`) return kwargs(band_idx, spin, structure)
  return is_per_mode_style(kwargs)
    ? (kwargs[is_acoustic ? `acoustic` : `optical`] ?? {})
    : kwargs
}

// Where a band meets an energy (e.g. E_F) along the plotted path: its plot x and Cartesian k,
// interpolated linearly between the q-points around a sign change, so the k sits on the drawn
// k-path where it pierces that energy's isosurface. A q-point exactly at the energy (a band
// passing through it, touching it from either side, a branch starting there, every q-point of
// a flat run) is one crossing at the q-point.
export interface BandCrossing {
  band_idx: number
  spin: `up` | `down`
  x: number
  k: Vec3
}
// Each band channel's [min, max] (NaN q-points ignored), once per band array: an energy
// outside it meets no q-point of the band, so band_crossings skips the band without a scan
const band_extents = new WeakMap<readonly number[], Vec2>()
export function band_crossings(
  band_struct: types.BaseBandStructure,
  energy: number,
  k_points: Vec3[], // band_struct's q-points in Cartesian k (band_k_path's points)
  x_positions: Record<string, Vec2>, // Bands' x_positions
  include: (band_idx: number, spin: `up` | `down`) => boolean = () => true,
): BandCrossing[] {
  const crossings: BandCrossing[] = []
  // a q-point shared by two branches (same index, or a repeated q-point where they meet) is
  // one crossing
  const seen = new Set<string>()
  const { bands, spin_down_bands = [] } = band_struct
  for (const [branch, range] of plotted_branches(band_struct, x_positions)) {
    const { start_index, end_index } = branch
    const x_at = (qpoint_idx: number) => branch_x(band_struct, branch, range, qpoint_idx)
    for (const [spin, channel] of [
      [`up`, bands],
      [`down`, spin_down_bands],
    ] as const) {
      for (const [band_idx, energies] of channel.entries()) {
        if (!include(band_idx, spin)) continue
        let extent = band_extents.get(energies)
        if (!extent) band_extents.set(energies, (extent = array_extent(energies)))
        if (energy < extent[0] || energy > extent[1]) continue
        for (let qpoint_idx = start_index; qpoint_idx <= end_index; qpoint_idx++) {
          const [e_here, e_next] = [energies[qpoint_idx], energies[qpoint_idx + 1]]
          if (e_here === energy) {
            const [x, k] = [x_at(qpoint_idx), k_points[qpoint_idx]]
            const key = `${spin} ${band_idx} ${x} ${k}`
            if (seen.has(key)) continue
            seen.add(key)
            crossings.push({ band_idx, spin, x, k })
          } else if (
            qpoint_idx < end_index &&
            Number.isFinite(e_here + e_next) &&
            e_next !== energy &&
            e_here < energy !== e_next < energy
          ) {
            const frac = (energy - e_here) / (e_next - e_here)
            const k_here = k_points[qpoint_idx]
            const k_step = subtract(k_points[qpoint_idx + 1], k_here)
            crossings.push({
              band_idx,
              spin,
              x: x_at(qpoint_idx) + frac * (x_at(qpoint_idx + 1) - x_at(qpoint_idx)),
              k: add(k_here, scale_vec(k_step, frac)),
            })
          }
        }
      }
    }
  }
  return crossings
}

// First and last q-point index of the path branch (e.g. Γ→X) containing a q-point, for
// highlighting the whole hovered segment in Bands and BrillouinZone. A symmetry point shared by
// two branches belongs to the earlier one; jumps lie between branches, so are never a segment.
export function branch_qpoint_range(
  band_struct: types.BaseBandStructure,
  qpoint_index: number,
): Vec2 | null {
  const branch = band_struct.branches.find(
    (candidate) =>
      qpoint_index >= candidate.start_index && qpoint_index <= candidate.end_index,
  )
  return branch ? [branch.start_index, branch.end_index] : null
}

// Q-point index at a plot x (each branch rescaled to its x-range): qpoint_x_position's inverse
export function find_qpoint_at_rescaled_x(
  band_struct: types.BaseBandStructure,
  rescaled_x: number,
  x_positions: Record<string, Vec2>,
): number | null {
  if (!band_struct.branches.length) return null
  const branches = plotted_branches(band_struct, x_positions)

  for (const [{ start_index: start_idx, end_index: end_idx }, [x_start, x_end]] of branches) {
    // Zero-length segment: match only if x is exactly at this point
    if (Math.abs(x_end - x_start) < 1e-6) {
      if (Math.abs(rescaled_x - x_start) < 1e-6) return start_idx
      continue
    }
    if (rescaled_x >= x_start - 1e-6 && rescaled_x <= x_end + 1e-6) {
      // invert branch_x's rescaling back to path distance
      const dist_min = band_struct.distance[start_idx]
      const dist_range = band_struct.distance[end_idx] - dist_min
      if (dist_range === 0) return start_idx
      const target_dist = dist_min + ((rescaled_x - x_start) / (x_end - x_start)) * dist_range
      // Closest q-point in this branch to the target distance
      let [closest_idx, min_diff] = [start_idx, Infinity]
      for (let idx = start_idx; idx <= end_idx; idx++) {
        const diff = Math.abs(band_struct.distance[idx] - target_dist)
        if (diff < min_diff) [closest_idx, min_diff] = [idx, diff]
      }
      return closest_idx
    }
  }

  // Fallback: closest plotted segment endpoint
  let [closest_idx, min_dist] = [0, Infinity]
  for (const [branch, [x_start, x_end]] of branches) {
    for (const [x_pos, idx] of [
      [x_start, branch.start_index],
      [x_end, branch.end_index],
    ] as const) {
      const dist = Math.abs(rescaled_x - x_pos)
      if (dist < min_dist) [closest_idx, min_dist] = [idx, dist]
    }
  }
  return closest_idx
}

// pymatgen Dos: densities spin-keyed, {1: number[], -1: number[]} or {"Spin.up": number[], ...}
type SpinDensities = Record<string, number[]>
interface PymatgenDos {
  // MSONable markers: hand-built DOS may omit them, but the format detectors key on them
  '@class'?: string
  '@module'?: string
  energies: number[]
  densities: SpinDensities | number[]
  efermi: number
}

// pymatgen CompleteDos (with projected DOS)
export interface PymatgenCompleteDos extends PymatgenDos {
  '@class'?: `CompleteDos` | `LobsterCompleteDos`
  structure?: Record<string, unknown>
  pdos?: Record<string, SpinDensities>[]
  atom_dos?: Record<string, PymatgenDos>
  spd_dos?: Record<string, PymatgenDos>
}

// Projected DOS (label → DOS per atom or orbital) of a pymatgen CompleteDos, optionally only
// `filter_keys` (e.g. ["Fe", "O"] for atoms or ["s", "p", "d"] for orbitals)
export function extract_pdos(
  dos: unknown,
  pdos_type: types.PdosType,
  filter_keys?: string[],
): Record<string, types.ElectronicDos> | null {
  if (!is_plain_object(dos)) return null

  const pdos_dict = (pdos_type === `atom` ? dos.atom_dos : dos.spd_dos) as
    | Record<string, PymatgenDos>
    | undefined
  if (!pdos_dict || typeof pdos_dict !== `object`) return null

  const result: Record<string, types.ElectronicDos> = {}
  for (const [key, nested_dos] of Object.entries(pdos_dict)) {
    if (filter_keys?.length && !filter_keys.includes(key)) continue
    if (!nested_dos || typeof nested_dos !== `object`) continue
    const { energies, efermi } = nested_dos
    const spin_channels = extract_spin_channels<number[]>(nested_dos.densities)
    if (!spin_channels || !Array.isArray(energies)) continue
    const { up: densities, down } = spin_channels
    if (!Array.isArray(densities) || energies.length !== densities.length) continue
    // projections share the total DOS's unit
    const pdos = electronic_dos(energies, densities, down, { efermi, unit: dos.unit })
    if (!pdos) return null
    result[key] = pdos
  }
  return Object.keys(result).length > 0 ? result : null
}

// Element or site curves (label → DOS) of a site-projected phonon DOS, i.e. a pymatgen
// CompletePhononDos whose `pdos` holds one density row per site of its `structure`. Element
// curves sum their sites, in order of first appearance; site curves are labeled by majority
// element and 1-based site index (Na1). null without a valid projection of every site
export function extract_phonon_pdos(
  dos: unknown,
  project: `element` | `site`,
): Record<string, types.PhononDos> | null {
  if (!is_plain_object(dos) || !is_plain_object(dos.structure)) return null
  const { pdos, structure } = dos
  const { sites } = structure
  if (!Array.isArray(pdos) || !Array.isArray(sites)) return null
  if (pdos.length === 0 || pdos.length !== sites.length) return null

  const result: Record<string, types.PhononDos> = {}
  for (const [site_idx, densities] of pdos.entries()) {
    // a site's curve shares the total DOS's frequencies and unit
    const site_dos = normalize_dos({ ...dos, densities })
    if (site_dos?.type !== `phonon`) return null
    const element = get_majority_element((sites as Site[])[site_idx])
    if (!element) return null // a site without species is no site to project on
    const label = project === `site` ? `${element}${site_idx + 1}` : element
    const summed = result[label]?.densities
    if (!summed) result[label] = site_dos
    else for (const [idx, density] of site_dos.densities.entries()) summed[idx] += density
  }
  return result
}

const shift_dos_energies = <T extends PymatgenDos>(dos: T, shift: number): T => ({
  ...dos,
  efermi: dos.efermi - shift,
  energies: dos.energies.map((energy) => energy - shift),
})

// DOS energies relative to E_F (so E_F = 0), nested atom_dos and spd_dos too
export function shift_to_fermi(dos: PymatgenCompleteDos): PymatgenCompleteDos {
  const shift = dos.efermi
  const shift_nested = (nested?: Record<string, PymatgenDos>) =>
    nested &&
    Object.fromEntries(
      Object.entries(nested).map(([key, inner]) => [key, shift_dos_energies(inner, shift)]),
    )
  const atom_dos = shift_nested(dos.atom_dos)
  const spd_dos = shift_nested(dos.spd_dos)
  return {
    ...shift_dos_energies(dos, shift),
    efermi: 0, // Explicitly set to 0 (shift_dos_energies would give efermi - shift)
    ...(atom_dos && { atom_dos }),
    ...(spd_dos && { spd_dos }),
  }
}

// Band energies relative to the structure's own E_F (the band counterpart of shift_to_fermi), to
// compare materials whose Fermi energies differ on one axis. Throws without an efermi.
export function shift_bands_to_fermi<T extends types.BaseBandStructure>(band_structure: T): T {
  const { efermi, bands, spin_down_bands } = band_structure
  if (efermi === undefined) throw new Error(`Band structure has no efermi to shift by`)
  const shift = (band: number[]) => band.map((energy) => energy - efermi)
  const spin_down = spin_down_bands && { spin_down_bands: spin_down_bands.map(shift) }
  return { ...band_structure, efermi: 0, bands: bands.map(shift), ...spin_down }
}

// SVG path of a fat-band ribbon: the upper edge (y - half-width px, as SVG y grows downward)
// forward, then the lower edge back. The caller scales widths so ribbons share one scale.
export function generate_ribbon_path(
  x_values: number[],
  y_values: number[],
  half_widths_px: number[],
  x_scale_fn: (coord_x: number) => number,
  y_scale_fn: (coord_y: number) => number,
): string {
  const len = x_values.length
  if (len < 2 || len !== y_values.length || len !== half_widths_px.length) return ``
  const edge = (side: -1 | 1): string[] =>
    x_values.map((x_val, idx) => {
      const y_px = y_scale_fn(y_values[idx]) + side * half_widths_px[idx]
      return `${x_scale_fn(x_val).toFixed(2)},${y_px.toFixed(2)}`
    })
  return closed_edge_path(edge(-1), edge(1))
}

// SVG path tracing the upper edge forward and the lower edge backward, closed (edge points
// are pre-formatted `x,y` pixel pairs)
export const closed_edge_path = (upper_points: string[], lower_points: string[]): string =>
  [
    `M${upper_points[0]}`,
    ...upper_points.slice(1).map((point) => `L${point}`),
    ...lower_points.toReversed().map((point) => `L${point}`),
    `Z`,
  ].join(` `)

// Band energies within this of E_F count as touching it, not crossing it (eV): vasprun.xml
// rounds eigenvalues to 1e-4 eV, the tolerance pymatgen's BandStructure.is_metal also uses
const FERMI_LEVEL_TOL = 1e-4
// Filled means more than half occupied: smearing leaves band-edge occupations fractional and
// tetrahedron (Blöchl) corrections push them slightly outside [0, 1]
const FILLED_OCCUPATION = 0.5

// Electronic bands (each an array of energies over k) and how they are filled: per-state
// occupations shaped like the bands, or E_F (states below it are filled)
export type BandFilling = number | readonly (readonly number[])[]
export type FilledBands = { bands: readonly (readonly number[])[]; filling: BandFilling }
type SpinChannel = FilledBands & { spin?: types.BandSpin }

// Throws naming the first mismatch only: real band structures have ~100 bands per channel
function check_occupations({ bands, filling, spin }: SpinChannel): void {
  if (typeof filling === `number`) return
  const rows = spin ? `spin-${spin} occupation row` : `occupation row`
  if (filling.length !== bands.length) {
    throw new Error(
      `electronic_band_gap: ${filling.length} ${rows}s for ${bands.length} bands`,
    )
  }
  const bad_idx = filling.findIndex(
    (row, band_idx) => row.length !== bands[band_idx].length || !row.every(Number.isFinite),
  )
  if (bad_idx !== -1) {
    throw new Error(
      `electronic_band_gap: ${rows} ${bad_idx} needs ${bands[bad_idx].length} finite values`,
    )
  }
}

// Highest filled (`top`) and lowest empty (`bottom`) state of one spin channel at each
// q-point, or null if a band is partially filled (a metal)
function channel_edges({ bands, filling, spin }: SpinChannel, n_qpoints: number) {
  const unset = (energy: number) => ({
    energies: new Float64Array(n_qpoints).fill(energy),
    band_indices: new Int32Array(n_qpoints),
  })
  const [top, bottom] = [unset(-Infinity), unset(Infinity)]
  for (const [band_idx, band] of bands.entries()) {
    let [has_filled, has_empty] = [false, false]
    for (let k_idx = 0; k_idx < band.length; k_idx++) {
      const energy = band[k_idx]
      if (!Number.isFinite(energy)) continue
      if (typeof filling === `number`) {
        // states within FERMI_LEVEL_TOL of E_F are neither
        has_filled ||= energy < filling - FERMI_LEVEL_TOL
        has_empty ||= energy > filling + FERMI_LEVEL_TOL
      } else if (filling[band_idx][k_idx] > FILLED_OCCUPATION) has_filled = true
      else has_empty = true
      if (has_filled && has_empty) return null
    }
    // a band without empty states (incl. one only touching E_F) is a valence band
    const [edges, sign] = has_empty ? [bottom, -1] : [top, 1]
    for (let k_idx = 0; k_idx < band.length; k_idx++) {
      const energy = band[k_idx]
      if (Number.isFinite(energy) && sign * (energy - edges.energies[k_idx]) > 0) {
        edges.energies[k_idx] = energy
        edges.band_indices[k_idx] = band_idx
      }
    }
  }
  return { top, bottom, spin }
}

// Band gap of electronic bands, its edges and the smallest direct gap; null for a metal (a band
// filled at some k-points, empty at others). `filling`: occupations shaped like `bands`
// (preferred: a non-SCF line-mode run takes E_F from the SCF mesh, so a VBM between its
// k-points can rise tens of meV above E_F while staying filled) or E_F. `spin_down` makes
// `bands`/`filling` the spin-up channel. Direct when one q-point reaches both edges within
// FERMI_LEVEL_TOL (matching either copy of a repeated junction point); edges then sit there,
// else at the first q-point along the path reaching each.
export function electronic_band_gap(
  bands: readonly (readonly number[])[],
  filling: BandFilling,
  spin_down?: FilledBands,
): types.ElectronicBandGap | null {
  const channels: SpinChannel[] = spin_down
    ? [
        { bands, filling, spin: `up` },
        { ...spin_down, spin: `down` },
      ]
    : [{ bands, filling }]
  for (const channel of channels) check_occupations(channel)
  let n_qpoints = 0
  for (const channel of channels) {
    for (const band of channel.bands) n_qpoints = Math.max(n_qpoints, band.length)
  }
  const per_channel = channels.map((channel) => channel_edges(channel, n_qpoints))
  if (!per_channel.every((edges) => edges !== null)) return null
  let [vbm_energy, cbm_energy] = [-Infinity, Infinity]
  for (const { top, bottom } of per_channel) {
    for (let k_idx = 0; k_idx < n_qpoints; k_idx++) {
      vbm_energy = Math.max(vbm_energy, top.energies[k_idx])
      cbm_energy = Math.min(cbm_energy, bottom.energies[k_idx])
    }
  }
  const gap = cbm_energy - vbm_energy
  if (!(Number.isFinite(gap) && gap > 0)) return null

  // The state reaching an edge energy (to within `tol`) at a q-point, from the first channel
  // that does
  const edge_at = (
    k_idx: number,
    side: `top` | `bottom`,
    target: number,
    tol: number,
  ): types.BandEdge | null => {
    for (const { [side]: edges, spin } of per_channel) {
      if (Math.abs(edges.energies[k_idx] - target) <= tol)
        return {
          energy: target,
          band_idx: edges.band_indices[k_idx],
          qpoint_idx: k_idx,
          ...(spin && { spin }),
        }
    }
    return null
  }
  // The shared q-point of a direct gap, else the first one reaching the edge exactly. The
  // edge energy is the global extremum either way.
  let [vbm, cbm]: [types.BandEdge | null, types.BandEdge | null] = [null, null]
  let is_direct = false
  for (let k_idx = 0; k_idx < n_qpoints; k_idx++) {
    const top = edge_at(k_idx, `top`, vbm_energy, FERMI_LEVEL_TOL)
    if (top) {
      const bottom = edge_at(k_idx, `bottom`, cbm_energy, FERMI_LEVEL_TOL)
      if (bottom) {
        ;[vbm, cbm, is_direct] = [top, bottom, true]
        break
      }
    }
    vbm ??= edge_at(k_idx, `top`, vbm_energy, 0)
    cbm ??= edge_at(k_idx, `bottom`, cbm_energy, 0)
  }
  if (!vbm || !cbm) throw new Error(`electronic_band_gap: failed to locate band edges`)

  // Smallest vertical gap within one spin channel (first q-point on ties); none when no
  // channel has both filled and empty bands (e.g. every spin-up band filled, every down empty)
  let direct_gap: types.ElectronicBandGap[`direct_gap`] = null
  for (const { top, bottom, spin } of per_channel) {
    for (let k_idx = 0; k_idx < n_qpoints; k_idx++) {
      const energy = bottom.energies[k_idx] - top.energies[k_idx]
      if (Number.isFinite(energy) && energy < (direct_gap?.energy ?? Infinity))
        direct_gap = { energy, qpoint_idx: k_idx, ...(spin && { spin }) }
    }
  }
  return { gap, vbm, cbm, is_direct, direct_gap }
}

// A shared axis cannot mix frequencies and energies. Validate every material, including maps
// whose first dataset is empty, before rendering or computing a combined range.
export function spectral_type(
  ...collections: Record<string, { type: types.BandStructureType }>[]
): types.BandStructureType | undefined {
  let result: types.BandStructureType | undefined
  for (const collection of collections) {
    for (const [label, { type }] of Object.entries(collection)) {
      if (type !== `phonon` && type !== `electronic`)
        throw new Error(`Invalid spectral type for "${label}": ${type}`)
      if (result && type !== result)
        throw new Error(`Cannot mix ${result} and ${type} spectra (material "${label}")`)
      result = type
    }
  }
  return result
}

// Fermi level of the first canonical dataset; collection order controls the shared reference.
export function extract_efermi(
  data: Record<string, types.BaseBandStructure | types.DosData>,
): number | undefined {
  const first = Object.values(data)[0]
  return first && `efermi` in first ? first.efermi : undefined
}

// Fold over the original rows in order. Flattening first copies millions of samples.
function frequency_stats(rows: readonly (readonly number[])[]) {
  let [min, max, neg, total] = [Infinity, -Infinity, 0, 0]
  for (const row of rows) {
    for (const value of row) {
      if (!Number.isFinite(value)) continue
      if (value < min) min = value
      if (value > max) max = value
      total += Math.abs(value)
      if (value < 0) neg -= value
    }
  }
  return { min, max, negative: total > 0 ? neg / total : 0 }
}

// Fraction of |values| that are negative, used to detect imaginary phonon modes.
export const negative_fraction = (values: readonly number[]): number =>
  frequency_stats([values]).negative

// Frequencies (THz) below -ACOUSTIC_FREQ_THRESHOLD where a phonon DOS carries density, from
// each DOS whose density there is at least IMAGINARY_MODE_NOISE_THRESHOLD of its total |density|.
// The DOS counterpart of a band below the cutoff: a grid that merely extends below 0 at
// (near-)zero density yields none, a real imaginary-mode peak yields its frequencies.
export function dos_imaginary_frequencies(doses: Iterable<types.DosData>): number[] {
  const imaginary: number[] = []
  for (const dos of doses) {
    if (dos.type !== `phonon`) continue
    let [weight_below, weight_total] = [0, 0]
    const start = imaginary.length
    for (const [idx, freq] of dos.frequencies.entries()) {
      const weight = Math.abs(dos.densities[idx])
      if (!Number.isFinite(weight) || !Number.isFinite(freq)) continue
      weight_total += weight
      if (freq < -ACOUSTIC_FREQ_THRESHOLD && weight > 0) {
        weight_below += weight
        imaginary.push(freq)
      }
    }
    if (!(weight_total > 0 && weight_below / weight_total >= IMAGINARY_MODE_NOISE_THRESHOLD))
      imaginary.length = start
  }
  return imaginary
}

// Whether raw band structure input carries electronic markers: an efermi field, pymatgen
// kpoints (phonon input has qpoints), a BandStructure* (not Phonon*) @class or an
// electronic_structure @module. Must run on the raw input: normalization strips these fields.
export function is_electronic_band_struct(band_struct: unknown): boolean {
  if (!is_plain_object(band_struct)) return false
  if (band_struct.type === `electronic`) return true
  if (band_struct.type === `phonon`) return false
  if (typeof band_struct.efermi === `number`) return true
  if (is_filled_array(band_struct.kpoints)) return true
  const { '@class': py_class, '@module': py_module } = band_struct
  return (
    (typeof py_class === `string` &&
      py_class.startsWith(`BandStructure`) &&
      !py_class.includes(`Phonon`)) ||
    (typeof py_module === `string` && py_module.includes(`electronic_structure`))
  )
}

// Min/max of the finite `values` padded by `padding_factor` of the span; a phonon range whose
// negatives are numerical noise (< IMAGINARY_MODE_NOISE_THRESHOLD) is clamped to start at 0.
// A genuine imaginary mode (any of `mode_values`, the band frequencies in THz, below
// -ACOUSTIC_FREQ_THRESHOLD) is never noise, even when one soft branch in a large cell is a
// tiny fraction of all values. A DOS grid alone is no such signal (it extends below 0 with
// zero density), so callers mixing one in pass the bands plus dos_imaginary_frequencies.
export function padded_frequency_range(
  values: readonly number[],
  is_phonon: boolean,
  padding_factor = 0.02,
  mode_values: readonly number[] = values,
): Vec2 | undefined {
  return range_from_rows([values], is_phonon, padding_factor, () =>
    mode_values.some(is_imaginary),
  )
}

const is_imaginary = (freq: number) => freq < -ACOUSTIC_FREQ_THRESHOLD

function range_from_rows(
  rows: readonly (readonly number[])[],
  is_phonon: boolean,
  padding_factor: number,
  has_imaginary: () => boolean,
): Vec2 | undefined {
  const { min, max, negative } = frequency_stats(rows)
  if (min === Infinity) return undefined
  const clamp_noise =
    is_phonon && min < 0 && negative < IMAGINARY_MODE_NOISE_THRESHOLD && !has_imaginary()
  const lower = clamp_noise ? 0 : min
  const padding = (max - lower) * padding_factor
  return [lower === 0 ? 0 : lower - padding, max + padding]
}

// The one energy unit of electronic DOS shown on one axis (undefined: none is electronic);
// throws on a mix, and with `beside_bands` on any but eV, the unit band structures are in
// (normalize_band_structure converts them), since one axis cannot show two units
export function electronic_energy_unit(
  doses: Iterable<types.DosData>,
  beside_bands = false,
): ElectronEnergyUnit | null | undefined {
  const units = new Set<ElectronEnergyUnit | null>()
  for (const dos of doses) if (dos.type === `electronic`) units.add(dos.energy_unit)
  if (beside_bands && units.size) units.add(`eV`)
  if (units.size > 1) {
    const names = [...units].map(energy_unit_text).join(` and `)
    throw new Error(`Cannot plot electronic energies in ${names} on one energy axis`)
  }
  return units.size ? [...units][0] : undefined
}

// Shared frequency/energy range of bands, DOS and `measured` values (e.g. Bands'
// experimental_extent), see padded_frequency_range
export function compute_frequency_range(
  band_structs: Record<string, types.BaseBandStructure>,
  doses: Record<string, types.DosData>,
  padding_factor = 0.02,
  measured: readonly number[] = [],
): Vec2 | undefined {
  const type = spectral_type(band_structs, doses)
  const dos = Object.values(doses)
  electronic_energy_unit(dos, Object.keys(band_structs).length > 0)
  const rows = Object.values(band_structs).flatMap(({ bands, spin_down_bands }) =>
    spin_down_bands ? [...bands, ...spin_down_bands] : bands,
  )
  const grids = dos.map((entry) =>
    entry.type === `phonon` ? entry.frequencies : entry.energies,
  )
  return range_from_rows(
    [...rows, ...grids, measured],
    type === `phonon`,
    padding_factor,
    () =>
      rows.some((band) => band.some(is_imaginary)) ||
      dos_imaginary_frequencies(dos).length > 0,
  )
}

// DOS tooltip content from the axis labels and the hovered point's formatted values. The
// series label is the title only when several DOS are plotted. A bare axis label falls back to
// the default one, which names the particle (electron or phonon) and the density's unit under
// `normalize`.
export function format_dos_tooltip(opts: {
  x_formatted: string
  y_formatted: string
  label: string | null
  is_horizontal: boolean // frequency/energy on y and density on x
  is_phonon: boolean
  // the phonon frequency unit, or the electronic energy unit (null: unknown)
  units: FrequencyUnit | ElectronEnergyUnit | null
  normalize?: types.NormalizationMode // default null (none)
  x_axis_label: string
  y_axis_label: string
  num_series: number
}): { title?: string; lines: { label: string; value: string; unit?: string }[] } {
  const { x_formatted, y_formatted, label, is_horizontal, is_phonon, units } = opts
  const [x_parsed, y_parsed] = [opts.x_axis_label, opts.y_axis_label].map(parse_axis_label)
  const freq_default = parse_axis_label(spectral_value_label(is_phonon, units))
  const density_default = parse_axis_label(
    dos_density_label(
      is_phonon,
      false,
      opts.normalize ?? null,
      is_phonon ? null : parse_electron_energy_unit(units),
    ),
  )
  const freq_line = (parsed: { name: string; unit?: string }, value: string) => ({
    label: parsed.name || freq_default.name,
    value,
    unit: parsed.unit ?? freq_default.unit,
  })
  const density_line = (parsed: { name: string; unit?: string }, value: string) =>
    parsed.name
      ? { label: parsed.name, value, unit: parsed.unit }
      : { label: density_default.name, value, unit: density_default.unit }
  // the y-axis quantity comes first: frequency/energy when horizontal, density when vertical
  const lines = is_horizontal
    ? [freq_line(y_parsed, y_formatted), density_line(x_parsed, x_formatted)]
    : [density_line(y_parsed, y_formatted), freq_line(x_parsed, x_formatted)]
  return { title: opts.num_series > 1 && label ? label : undefined, lines }
}

// Spin mode options for DOS visualization
export const SPIN_MODES = [
  { value: `mirror`, label: `↕`, title: `Mirror: spin-up above, spin-down below zero` },
  { value: `overlay`, label: `≡`, title: `Overlay: both spins on same axis` },
  { value: `up_only`, label: `↑`, title: `Show spin-up only` },
  { value: `down_only`, label: `↓`, title: `Show spin-down only` },
] as const satisfies readonly { value: types.SpinMode; label: string; title: string }[]

// Normalization mode options
export const NORMALIZATION_MODES = [
  { value: null, label: `None` },
  { value: `max`, label: `Max=1` },
  { value: `sum`, label: `Sum=1` },
  { value: `integral`, label: `∫=1` },
] as const satisfies readonly { value: types.NormalizationMode; label: string }[]

// Validate sigma_range: ensures min < max, returns [0, 1] if invalid
export const validate_sigma_range = ([min, max]: Vec2): Vec2 =>
  Number.isFinite(min) && Number.isFinite(max) && min < max ? [min, max] : [0, 1]

// === Band Tooltip Helpers ===

// Per-point metadata for band tooltip display
export interface BandPointMeta extends Record<string, unknown> {
  aria_label: string
  band_idx: number
  qpoint_idx: number
  spin: `up` | `down`
  is_acoustic: boolean | null
  nb_bands: number
  frac_coords: Vec3 | null
  qpoint_label: string | null
  band_width: number | null
  slope: number | null
}

// Local slope (dω/dk or dE/dk): central difference for interior points, one-sided at the ends
const compute_slope = (x_vals: number[], y_vals: number[], idx: number): number | null => {
  const lower = Math.max(0, idx - 1)
  const upper = Math.min(x_vals.length - 1, idx + 1)
  const delta_x = x_vals[upper] - x_vals[lower]
  return delta_x ? (y_vals[upper] - y_vals[lower]) / delta_x : null
}

// A q-point counts as Gamma when every fractional coordinate is within 0.01 of an integer
export const is_gamma_point = (frac_coords: Vec3): boolean =>
  are_qpoints_equivalent(frac_coords, [0, 0, 0], 0.01)

// Whether every q-point of a mode set sits at Gamma (zone-centre data, no band path)
export const is_gamma_only = ({ qpoints }: Pick<types.PhononModeData, 'qpoints'>): boolean =>
  qpoints.every(({ q_position }) => is_gamma_point(q_position))

// Indices of the Gamma points (q ≈ integer lattice point) in a band structure
export const find_gamma_indices = (band_structure: types.BaseBandStructure): number[] =>
  band_structure.qpoints.flatMap(({ frac_coords }, q_idx) =>
    is_gamma_point(frac_coords) ? [q_idx] : [],
  )

// Threshold below which a band's frequency at Gamma is considered acoustic (THz).
// Assumes bands are stored in THz (normalize_band_structure converts to THz).
export const ACOUSTIC_FREQ_THRESHOLD = 0.5

// Indices of the acoustic modes among one Gamma point's frequencies (THz): the three lowest
// |frequency| ones, those below `threshold`. Soft optical modes can lie below it too.
export const acoustic_indices = (
  frequencies: number[],
  threshold = ACOUSTIC_FREQ_THRESHOLD,
): number[] =>
  [...frequencies.keys()]
    .toSorted((left, right) => Math.abs(frequencies[left]) - Math.abs(frequencies[right]))
    .slice(0, 3)
    .filter((mode_idx) => Math.abs(frequencies[mode_idx]) < threshold)

// Indices of the bands that are acoustic at any of the Gamma points, or null without one
// (can't tell)
export const acoustic_band_indices = (
  { bands }: types.BaseBandStructure,
  gamma_indices: number[],
): Set<number> | null =>
  gamma_indices.length === 0
    ? null
    : new Set(
        gamma_indices.flatMap((gamma_idx) =>
          acoustic_indices(bands.map((band) => band[gamma_idx])),
        ),
      )

// Per-point tooltip metadata of a band series
export function build_point_metadata(opts: {
  x_vals: number[]
  y_vals: number[]
  band_idx: number
  spin: `up` | `down`
  is_acoustic: boolean | null
  bs: types.BaseBandStructure
  start_idx: number
}): BandPointMeta[] {
  const { x_vals, y_vals, band_idx, spin, is_acoustic, bs: band_structure, start_idx } = opts
  return x_vals.map((_, pt_idx) => {
    const global_idx = start_idx + pt_idx
    const qpoint = band_structure.qpoints[global_idx]
    return {
      aria_label: `Select band ${band_idx + 1}, q-point ${global_idx + 1}`,
      band_idx,
      qpoint_idx: global_idx,
      spin,
      is_acoustic,
      nb_bands: band_structure.nb_bands,
      frac_coords: qpoint?.frac_coords ?? null,
      qpoint_label: qpoint?.label ?? null,
      band_width: band_structure.band_widths?.[band_idx]?.[global_idx] ?? null,
      slope: compute_slope(x_vals, y_vals, pt_idx),
    }
  })
}
