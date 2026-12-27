// Radial functions of a pseudopotential: resampling, plane-wave convergence and 3D volumes
import { BOHR_TO_ANGSTROM } from '#lib/constants.ts'
import { EV_PER_ENERGY_UNIT } from '#lib/spectral/frequency-units.ts'
import { make_volume, type VolumetricData } from '#lib/isosurface/types.ts'
import type { Matrix3x3 } from '#lib/math.ts'
import type { RadialChannel } from './parse.ts'

// Values at ascending `points`, by cubic interpolation through the four nearest mesh points
export function interpolate_radial(
  radii: Float64Array,
  values: Float64Array,
  points: Float64Array,
): Float64Array {
  const last = values.length - 1 // zero past it
  if (last < 3) throw new Error(`Radial mesh needs 4 points, got ${values.length}`)
  const interpolated = new Float64Array(points.length)
  let hi = 1
  for (const [idx, radius] of points.entries()) {
    if (radius > radii[last]) break
    while (hi < last && radii[hi] < radius) hi++
    const first = Math.max(0, Math.min(hi - 2, last - 3))
    for (let node = first; node < first + 4; node++) {
      let weight = 1
      for (let other = first; other < first + 4; other++) {
        if (other !== node) weight *= (radius - radii[other]) / (radii[node] - radii[other])
      }
      interpolated[idx] += weight * values[node]
    }
  }
  return interpolated
}

// Values at 0, step, 2·step, ... up to r_max. Meshes are logarithmic, too coarse far out to
// resolve fast oscillations and slow to look up, so everything downstream reads this instead.
export function resample_radial(
  radii: Float64Array,
  values: Float64Array,
  r_max: number,
  step = 0.02,
): { step: number; values: Float64Array } {
  const n_points = Math.floor(r_max / step + 1e-9) + 1
  const points = Float64Array.from({ length: n_points }, (_, idx) => idx * step)
  return { step, values: interpolate_radial(radii, values, points) }
}

// Simpson's rule over the mesh, closing an even number of points with a trapezoid
export function integrate_radial(integrand: ArrayLike<number>, weights: ArrayLike<number>) {
  const at = (idx: number) => integrand[idx] * weights[idx]
  let sum = 0
  let idx = 0
  for (; idx + 2 < integrand.length; idx += 2)
    sum += (at(idx) + 4 * at(idx + 1) + at(idx + 2)) / 3
  return idx + 1 < integrand.length ? sum + (at(idx) + at(idx + 1)) / 2 : sum
}

// ∫|χ|²dr: 1 for a norm-conserving orbital. Ultrasoft and PAW ones differ from 1, their
// augmentation charge makes up for it.
export const radial_norm = (values: Float64Array, weights: Float64Array): number =>
  integrate_radial(
    values.map((value) => value ** 2),
    weights,
  )

// Radius in Bohr past which |f(r)| stays below `fraction` of its peak
export function amplitude_radius(
  radii: Float64Array,
  values: Float64Array,
  fraction: number,
): number {
  const amplitudes = values.map((value, idx) =>
    radii[idx] > 0 ? Math.abs(value) / radii[idx] : 0,
  )
  const peak = amplitudes.reduce((max, value) => Math.max(max, value), 0)
  const last = amplitudes.findLastIndex((value) => value > 0 && value >= fraction * peak)
  return radii[Math.min(last + 1, values.length - 1)]
}

// Spherical Bessel function j_l. The recurrence loses digits for small x, the series converges
// fast there.
export function spherical_bessel(l: number, x: number): number {
  if (x < l + 1) {
    let term = 1
    for (let odd = 1; odd <= l; odd++) term *= x / (2 * odd + 1)
    let sum = term
    for (let order = 1; Math.abs(term) > 1e-17 * Math.abs(sum); order++) {
      term *= -(x * x) / (2 * order * (2 * order + 2 * l + 1))
      sum += term
    }
    return sum
  }
  let [previous, current] = [Math.cos(x) / x, Math.sin(x) / x]
  for (let order = 0; order < l; order++) {
    ;[previous, current] = [current, ((2 * order + 1) / x) * current - previous]
  }
  return current
}

// Kinetic energy (meV) of a pseudo-orbital in the plane waves above each cutoff (Ry), what a
// calculation at that cutoff leaves out: Rappe et al., Phys. Rev. B 41, 1227 (1990). The
// orbital's plane waves are followed up to 4 times the largest cutoff.
export function missed_kinetic_energy(
  radii: Float64Array,
  channel: Pick<RadialChannel, `values` | `l`>,
  cutoffs: readonly number[],
): number[] {
  const { step, values } = resample_radial(
    radii,
    channel.values,
    amplitude_radius(radii, channel.values, 1e-6),
  )
  const q_max = 2 * Math.sqrt(Math.max(...cutoffs))
  const dq = 0.05
  const n_q = Math.ceil(q_max / dq)
  // T(q) = q⁴ |χ(q)|², χ(q) = √(2/π) ∫ χ(r) r j_l(qr) dr, summed down from q_max
  const density = Array.from({ length: n_q + 1 }, (_, q_idx) => {
    const wave_number = q_idx * dq
    let sum = 0
    for (let idx = 1; idx < values.length; idx++) {
      const radius = idx * step
      sum += values[idx] * radius * spherical_bessel(channel.l, wave_number * radius)
    }
    return (2 / Math.PI) * (sum * step) ** 2 * wave_number ** 4
  })
  const above = new Float64Array(n_q + 1)
  for (let q_idx = n_q - 1; q_idx >= 0; q_idx--) {
    above[q_idx] = above[q_idx + 1] + ((density[q_idx] + density[q_idx + 1]) / 2) * dq
  }
  return cutoffs.map((cutoff) => {
    const position = Math.sqrt(cutoff) / dq
    const q_idx = Math.min(Math.floor(position), n_q - 1)
    const rest = q_idx + 1 - position // of the grid interval the cutoff falls into
    const at_cutoff = density[q_idx] * rest + density[q_idx + 1] * (1 - rest)
    const energy = above[q_idx + 1] + ((at_cutoff + density[q_idx + 1]) / 2) * rest * dq
    return energy * EV_PER_ENERGY_UNIT.Ry * 1000
  })
}

// === Orbitals in 3D ===

type Harmonic = { label: string; at: (x: number, y: number, z: number) => number }
const scaled = (label: string, norm: number, shape: Harmonic[`at`]): Harmonic => ({
  label,
  at: (x, y, z) => norm * shape(x, y, z),
})
const root = (value: number) => Math.sqrt(value / Math.PI)

// Real spherical harmonics of a unit vector by l, in alphabetical order
export const REAL_HARMONICS: readonly (readonly Harmonic[])[] = [
  [scaled(`s`, root(1) / 2, () => 1)],
  [
    scaled(`p<sub>x</sub>`, root(3) / 2, (x) => x),
    scaled(`p<sub>y</sub>`, root(3) / 2, (_x, y) => y),
    scaled(`p<sub>z</sub>`, root(3) / 2, (_x, _y, z) => z),
  ],
  [
    scaled(`d<sub>x²−y²</sub>`, root(15) / 4, (x, y) => x * x - y * y),
    scaled(`d<sub>xy</sub>`, root(15) / 2, (x, y) => x * y),
    scaled(`d<sub>xz</sub>`, root(15) / 2, (x, _y, z) => x * z),
    scaled(`d<sub>yz</sub>`, root(15) / 2, (_x, y, z) => y * z),
    scaled(`d<sub>z²</sub>`, root(5) / 4, (_x, _y, z) => 3 * z * z - 1),
  ],
  [
    scaled(`f<sub>x(x²−3y²)</sub>`, root(35 / 2) / 4, (x, y) => x * (x * x - 3 * y * y)),
    scaled(`f<sub>xyz</sub>`, root(105) / 2, (x, y, z) => x * y * z),
    scaled(`f<sub>xz²</sub>`, root(21 / 2) / 4, (x, _y, z) => x * (5 * z * z - 1)),
    scaled(`f<sub>y(3x²−y²)</sub>`, root(35 / 2) / 4, (x, y) => y * (3 * x * x - y * y)),
    scaled(`f<sub>yz²</sub>`, root(21 / 2) / 4, (_x, y, z) => y * (5 * z * z - 1)),
    scaled(`f<sub>z(x²−y²)</sub>`, root(105) / 4, (x, y, z) => z * (x * x - y * y)),
    scaled(`f<sub>z³</sub>`, root(7) / 4, (_x, _y, z) => z * (5 * z * z - 3)),
  ],
]

// Files and the functions here use Bohr and Rydberg. The viewer converts to these units.
export const LENGTH_UNITS = { Å: BOHR_TO_ANGSTROM, Bohr: 1 } as const // per Bohr
export type LengthUnit = keyof typeof LENGTH_UNITS

export const cube_matrix = (edge: number): Matrix3x3 => [
  [edge, 0, 0],
  [0, edge, 0],
  [0, 0, edge],
]
// Samples `at` (x, y, z and r in Bohr) on a cube of ±`half_width` Bohr around the nucleus. The
// cube itself is in Å like every 3D scene.
function sample_cube(
  half_width: number,
  n_grid: number,
  fields: Pick<VolumetricData, `id` | `units`>,
  at: (x: number, y: number, z: number, radius: number) => number,
): VolumetricData {
  if (!Number.isInteger(n_grid) || n_grid < 2 || !(half_width > 0 && half_width < Infinity))
    throw new RangeError(
      `Expected a grid of 2 or more points and a finite half width, got ${n_grid} and ${half_width}`,
    )
  const coords = Array.from(
    { length: n_grid },
    (_, idx) => half_width * ((2 * idx) / (n_grid - 1) - 1),
  )
  const grid = new Float64Array(n_grid ** 3)
  let flat = 0
  for (const x of coords) {
    for (const y of coords) {
      for (const z of coords) grid[flat++] = at(x, y, z, Math.hypot(x, y, z))
    }
  }
  const half_edge = half_width * BOHR_TO_ANGSTROM
  return make_volume(grid, [n_grid, n_grid, n_grid], {
    ...fields,
    lattice: cube_matrix(2 * half_edge),
    origin: [-half_edge, -half_edge, -half_edge],
    periodic: false,
  })
}

// f(r)·Y(direction) in Å^-3/2 on a cube of ±`half_width` Bohr around the nucleus
export function orbital_volume(
  radii: Float64Array,
  { values, l }: Pick<RadialChannel, `values` | `l`>,
  {
    half_width,
    shape_idx = 0,
    n_grid = 72,
    id,
  }: {
    half_width: number
    shape_idx?: number // into REAL_HARMONICS[l]
    n_grid?: number
    id: string
  },
): VolumetricData {
  const harmonic = REAL_HARMONICS[l]?.[shape_idx]
  if (!harmonic) throw new RangeError(`No real harmonic ${shape_idx} for l=${l}`)
  const { step, values: radial } = resample_radial(radii, values, half_width * 2)
  // f = (r·f)/r, except at the nucleus, where only s functions have a value
  const scale = BOHR_TO_ANGSTROM ** -1.5
  const amplitude = radial.map((value, idx) => (scale * value) / (idx * step))
  amplitude[0] = l === 0 ? 2 * amplitude[1] - amplitude[2] : 0
  const fields = { id, units: `Å^-3/2` }
  return sample_cube(half_width, n_grid, fields, (x, y, z, radius) => {
    const position = radius / step
    const idx = Math.floor(position)
    const value = amplitude[idx] + (amplitude[idx + 1] - amplitude[idx]) * (position - idx)
    const inverse = radius > 0 ? 1 / radius : 0
    return value * harmonic.at(x * inverse, y * inverse, z * inverse)
  })
}

// Depth in Å below the sphere touching the cube's faces. Its isosurface at
// half_width - r is a sphere of radius r.
export const core_sphere_volume = (half_width: number, n_grid = 48): VolumetricData =>
  sample_cube(
    half_width,
    n_grid,
    { id: `core radius`, units: `Å` },
    (_x, _y, _z, radius) => (half_width - radius) * BOHR_TO_ANGSTROM,
  )
