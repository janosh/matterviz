// Per-atom local order for telling solid from liquid, e.g. in solid-liquid coexistence MD.
//
// Steinhardt bond-orientational order (Steinhardt, Nelson & Ronchetti, PRB 28, 784 (1983)) at
// degree l:
//
//   q_lm(i) = 1/N_b(i) Σ_j Y_lm(r̂_ij),   q_l(i) = sqrt(4π/(2l+1) Σ_m |q_lm(i)|²)
//
// l = 6 separates close-packed, bcc and simple liquids best, but thermal noise scrambles it in
// open lattices: at Lindemann-level noise (Gaussian σ = 0.07 d per axis) simple cubic and rock
// salt read 42% solid at l = 6 and 100% at l = 4, where their octahedral shell carries its
// signal (q4 = 0.76, q6 = 0.35), and diamond 90% vs 97%; fcc, hcp and bcc collapse at l = 4
// (68%, 1%, 0%). Diamond's tetrahedral shell carries its signal at the odd l = 3 (q3 = 0.75,
// q4 = 0.51): a MACE-MP-0 Si crystal at 1518 K (0.9 T_m) reads 99% solid at l = 3, 66% at l = 4
// and 48% at l = 6. So the default degree is 3 for a median shell of at most 4 neighbors that
// shows tetrahedral order, 4 for at most 6, else 6.
//
// Lechner & Dellago, JCP 129, 114707 (2008) average the q_lm over the atom and its neighbors
// before taking the norm, which narrows the crystal and liquid distributions until they barely
// overlap:
//
//   q̄_lm(i) = 1/(N_b(i) + 1) Σ_{k ∈ {i} ∪ N_b(i)} q_lm(k)
//
// The solid/liquid label is the ten Wolde-Frenkel solid-like bond count (ten Wolde,
// Ruiz-Montero & Frenkel, JCP 104, 9932 (1996)): bond i-j is solid-like when the normalized
// q_l vectors align, (-1)^l Re Σ_m q_lm(i) q*_lm(j) / (|q_l(i)| |q_l(j)|) > bond_threshold, and
// an atom with at least min_solid_bonds such bonds is solid. The sign is the parity of Y_lm: at
// odd l an atom whose shell is the inverse of its neighbor's (the two sublattices of diamond)
// has minus that neighbor's q_lm. It enters the q̄_lm average the same way.
//
// Neighbors are every site within one radius: the caller's, else the first minimum of g(r).
import { compute_lattice_params } from '#lib/math.ts'
import { format_num } from 'svelte-widgets/format'
import { first_shell, shell_volume } from '#lib/rdf/compute-rdf.ts'
import { gaussian_kernel_smooth } from '#lib/spectral/helpers.ts'
import type { AnyStructure, Pbc } from '#lib/structure/index.ts'
import {
  neighbor_query,
  neighbor_query_cutoff,
  visit_neighbor_distances,
} from '#lib/structure/neighbor-list.ts'
import { site_count } from '#lib/structure/site.ts'
import { has_usable_lattice, lattice_unavailable_reason } from '#lib/structure/validation.ts'

// rdf_first_minimum: how far above the uncorrelated g = 1 the smoothed g(r) must rise to count as
// the first coordination peak, in standard deviations of an ideal gas's smoothed g(r) at that
// radius (1 / sqrt(pairs under the smoothing kernel): 0.12 for 108 atoms at 0.6 s, 0.04 for 512
// at 0.85 s). A fixed g > 1.5 threw on a molten salt, whose unlike-ion peak is diluted by the
// like pairs in the species-blind g(r): MACE-MP-0 NaCl, 512 atoms, peaks at 1.29-1.37 as a
// liquid at 1290 K and 1.50-1.56 as a crystal at 967 K (simple liquids peak at 2-3). The radius,
// in units of the mean atomic spacing s, the peak is looked for from (nearest neighbors sit at
// 0.87 s in diamond up to 1.12 s in close packing, while closer in, the few pairs of a
// disordered sample are noise that passed for a peak in a third to all of 40 ideal-gas boxes);
// the smoothing width σ in units of s
const MIN_PEAK_SIGMAS = 4
const MIN_PEAK_RADIUS = 0.6
const SMOOTHING = 0.075
// Vacuum (a slab, a cluster in a box) inflates the mean spacing past the atoms' own: s is capped
// at the median 4th-nearest-neighbor distance over this ratio, which every dense lattice or
// liquid clears (4th neighbors sit at >= 0.87 s in diamond, ~0.96 s even in an ideal gas)
const NN4_PER_SPACING = 0.85

export interface LocalOrderOptions {
  // Neighbor shell radius in Å. Default: rdf_first_minimum of the structure. For a trajectory,
  // resolve it once (on one frame) and pass it to every frame so all share the same shell.
  cutoff?: number
  // Steinhardt degree l. Default: 3 when the median atom has at most TETRAHEDRAL_SHELL_MAX
  // neighbors (diamond) and at least MIN_TETRAHEDRAL_SOLID of the atoms read solid at it, 4 up
  // to OPEN_SHELL_MAX (simple cubic, rock salt), else 6. For a trajectory, resolve it once,
  // like cutoff.
  degree?: SteinhardtDegree
  // Normalized q_l·q_l above which a bond counts as solid-like, default 0.7
  bond_threshold?: number
  // Solid-like bonds an atom needs to be labeled solid. Default: a strict majority of the
  // structure's median neighbor count, floor(median / 2) + 1, i.e. the usual 7 for the 12
  // neighbors of fcc and hcp, 8 for bcc's 8 + 6, 4 for sc and rock salt, 3 for diamond. A fixed 7
  // labels every open lattice liquid. The result reports the count used. A median shell of
  // fewer than 3 (a cutoff inside the nearest-neighbor distance) throws instead.
  min_solid_bonds?: number
  pbc?: Pbc
}

export interface LocalOrderResult {
  cutoff: number // radius the neighbor shell was cut at, in Å
  degree: SteinhardtDegree // the option, else the median-shell default
  // Per-atom Steinhardt q_l and Lechner-Dellago q̄_l, NaN for atoms without neighbors
  q_l: Float64Array
  q_l_bar: Float64Array
  n_neighbors: Int32Array
  n_solid_bonds: Int32Array
  solid: Uint8Array // 1 = solid, 0 = liquid
  min_solid_bonds: number // the option, else the median-shell default
  solid_fraction: number
}

// Y_lm = N_lm P̃_l^m(z) (x + iy)^m for a unit bond (x, y, z), where P̃_l^m = P_l^m / sin^m θ is
// a polynomial in z = cos θ (Condon-Shortley phase), so no trigonometry is needed. The stored
// q_lm carry an extra sqrt(4π/(2l+1)), so q_l is just their norm: norm[m] = N_lm sqrt(4π/(2l+1))
// = sqrt((l-m)! / (l+m)!). Only m >= 0 is stored, as (re, im) pairs: Y_{l,-m} =
// (-1)^m conj(Y_lm), so a sum over m = -l..l doubles the m > 0 terms and the imaginary parts of
// those products cancel.
export const STEINHARDT_DEGREES = [3, 4, 6] as const
export type SteinhardtDegree = (typeof STEINHARDT_DEGREES)[number]
// Largest median shells that get l = 3 (diamond's 4, graphite's 3) and l = 4 (sc and rock salt,
// 6); bcc's 8 nearest neighbors alone already read better at l = 6
const TETRAHEDRAL_SHELL_MAX = 4
// Solid fraction at l = 3 below which a sparse shell is not taken for a tetrahedral crystal
const MIN_TETRAHEDRAL_SOLID = 0.1
const OPEN_SHELL_MAX = 6
const factorial = (num: number): number => (num > 1 ? num * factorial(num - 1) : 1)
// P̃_l^m(z) for m = 0..l, written into `out` (z2 = z²)
const LEGENDRE: Record<SteinhardtDegree, (z: number, z2: number, out: Float64Array) => void> =
  {
    3: (z, z2, out) => {
      out[0] = (z * (5 * z2 - 3)) / 2
      out[1] = (-3 / 2) * (5 * z2 - 1)
      out[2] = 15 * z
      out[3] = -15
    },
    4: (z, z2, out) => {
      out[0] = ((35 * z2 - 30) * z2 + 3) / 8
      out[1] = (-5 / 2) * z * (7 * z2 - 3)
      out[2] = (15 / 2) * (7 * z2 - 1)
      out[3] = -105 * z
      out[4] = 105
    },
    6: (z, z2, out) => {
      out[0] = (((231 * z2 - 315) * z2 + 105) * z2 - 5) / 16
      out[1] = (-21 / 8) * z * ((33 * z2 - 30) * z2 + 5)
      out[2] = (105 / 8) * ((33 * z2 - 18) * z2 + 1)
      out[3] = (-315 / 2) * z * (11 * z2 - 3)
      out[4] = (945 / 2) * (11 * z2 - 1)
      out[5] = -10395 * z
      out[6] = 10395
    },
  }
const harmonic_norms = (degree: SteinhardtDegree) =>
  Array.from({ length: degree + 1 }, (_unused, order) =>
    Math.sqrt(factorial(degree - order) / factorial(degree + order)),
  )

// Re Σ_{m=-l..l} a_lm conj(b_lm) of two stored blocks of `stride` = 2(l + 1) values (the m = 0
// imaginary part is always 0)
function dot_q_l(
  stride: number,
  left: Float64Array,
  left_base: number,
  right: Float64Array,
  right_base: number,
) {
  let total = left[left_base] * right[right_base]
  for (let idx = 2; idx < stride; idx++)
    total += 2 * left[left_base + idx] * right[right_base + idx]
  return total
}

// Radius of the first minimum of g(r) after its first peak, in Å: the conventional first
// coordination shell for both crystals and liquids. g(r) is binned at 1% of the mean atomic
// spacing s = (V/N)^(1/3) (capped in vacuum) out to 2.5 s (past the first minimum of every close-packed, bcc, sc
// and diamond lattice and of simple liquids) and Gaussian-smoothed with σ = SMOOTHING s. That
// width, not the sample's temperature, decides which shells merge: bcc's 8 + 6 neighbors at d
// and 1.155 d form one shell whether the lattice is ideal or thermal, so a run that starts from
// a cold lattice keeps the shell its hot frames have. An ideal lattice has an empty gap between
// shells instead of a minimum, so the radius is taken at the middle of the flat run of minimal
// bins.
export function rdf_first_minimum(
  structure: AnyStructure,
  { pbc }: { pbc?: Pbc } = {},
): number {
  const fail = (reason: string) => {
    throw new Error(`rdf_first_minimum: ${reason}; pass a cutoff instead`)
  }
  if (!has_usable_lattice(structure))
    return fail(`${lattice_unavailable_reason(structure, true)}`)
  const n_atoms = site_count(structure)
  if (n_atoms === 0) return fail(`structure has no sites`)
  const { volume } = compute_lattice_params(structure.lattice.matrix)
  const { offsets, distances } = neighbor_query(structure, { k: 4, pbc })
  const nn4 = Float64Array.from({ length: n_atoms }, (_unused, atom) =>
    offsets[atom + 1] > offsets[atom] ? distances[offsets[atom + 1] - 1] : Infinity,
  ).toSorted()[n_atoms >> 1]
  const spacing = Math.min(Math.cbrt(volume / n_atoms), nn4 / NN4_PER_SPACING)
  const [n_bins, r_max] = [250, 2.5 * spacing]
  const bin_size = r_max / n_bins
  // Unweighted pair counts (species play no part in where the first shell ends, and the worker
  // payload carries positions only), normalized like the RDF: g = counts V / (N² V_shell)
  const counts = new Float64Array(n_bins)
  visit_neighbor_distances(
    structure,
    { cutoff: r_max, pbc },
    {
      kinds: new Int32Array(n_atoms),
      weights: new Float64Array(n_atoms).fill(1),
      n_kinds: 1,
      bin_size,
      n_bins,
      counts,
    },
  )
  const radii = Array.from({ length: n_bins }, (_unused, bin) => (bin + 0.5) * bin_size)
  const g_r = radii.map(
    (radius, bin) => (counts[bin] * volume) / (n_atoms ** 2 * shell_volume(radius, bin_size)),
  )
  const smooth = gaussian_kernel_smooth(radii, g_r, SMOOTHING * spacing)
  const from_bin = Math.round((MIN_PEAK_RADIUS * spacing) / bin_size)
  const shell = first_shell(smooth, 1, from_bin)
  // Pairs of an ideal gas under the kernel (width 2 sqrt(π) σ) at the peak: their shot noise is
  // what a real peak has to clear
  const kernel_pairs = (radius: number) =>
    (n_atoms ** 2 * 4 * Math.PI * radius ** 2 * Math.sqrt(Math.PI) * SMOOTHING * spacing) /
    volume
  if (
    !shell ||
    !(smooth[shell.peak] > 1 + MIN_PEAK_SIGMAS / Math.sqrt(kernel_pairs(radii[shell.peak])))
  ) {
    return fail(
      `g(r) has no first peak ${MIN_PEAK_SIGMAS} standard deviations above an ideal gas's ` +
        `between ${format_num(MIN_PEAK_RADIUS * spacing)} and ${format_num(r_max)} Å (a gas, a ` +
        `crystal so hot its shells blur, or too few atoms to tell), so there is no shell to cut at`,
    )
  }
  if (!shell.min) return fail(`g(r) keeps falling out to ${format_num(r_max)} Å`)
  const [run_start, run_end] = shell.min
  return ((run_start + run_end) / 2 + 0.5) * bin_size
}

export function compute_local_order(
  structure: AnyStructure,
  options: LocalOrderOptions = {},
): LocalOrderResult {
  const { bond_threshold = 0.7, min_solid_bonds, pbc } = options
  const fail = (reason: string) => {
    throw new Error(`compute_local_order: ${reason}`)
  }
  const n_atoms = site_count(structure)
  if (n_atoms === 0) fail(`structure has no sites`)
  if (!(bond_threshold > -1 && bond_threshold < 1)) {
    fail(`bond_threshold must lie in (-1, 1), got ${bond_threshold}`)
  }
  if (
    min_solid_bonds !== undefined &&
    !(Number.isInteger(min_solid_bonds) && min_solid_bonds >= 1)
  ) {
    fail(`min_solid_bonds must be a positive integer, got ${min_solid_bonds}`)
  }
  if (options.degree !== undefined && !STEINHARDT_DEGREES.includes(options.degree)) {
    fail(`degree must be one of ${STEINHARDT_DEGREES.join(`, `)}, got ${options.degree}`)
  }
  const cutoff = options.cutoff ?? rdf_first_minimum(structure, { pbc })
  const { offsets, neighbors, deltas, distances } = neighbor_query_cutoff(structure, cutoff, {
    pbc,
  })
  const n_neighbors = Int32Array.from(
    { length: n_atoms },
    (_unused, atom) => offsets[atom + 1] - offsets[atom],
  )
  // A bond or two always align (one bond's q_lm is that of its reverse, l being even), so a shell
  // that short would label isolated pairs solid
  const median_neighbors = n_neighbors.toSorted()[n_atoms >> 1]
  if (min_solid_bonds === undefined && median_neighbors < 3) {
    fail(
      `the median atom has ${median_neighbors} neighbors within ${format_num(cutoff)} Å, too ` +
        `few to tell solid from liquid; raise the cutoff or pass min_solid_bonds`,
    )
  }
  const min_bonds = min_solid_bonds ?? Math.floor(median_neighbors / 2) + 1
  const classify = (degree: SteinhardtDegree): LocalOrderResult => {
    // Y_lm(-r̂) = (-1)^l Y_lm(r̂): at odd l an atom whose shell is the inverse of its neighbor's
    // (the two sublattices of diamond) has minus its q_lm, so the neighbor's enter with this sign
    const parity = degree % 2 === 0 ? 1 : -1
    const [stride, legendre, norms] = [
      2 * (degree + 1),
      LEGENDRE[degree],
      harmonic_norms(degree),
    ]
    const p_lm = new Float64Array(degree + 1)

    // q_lm(i): mean of Y_lm over the bonds
    const q_lm = new Float64Array(n_atoms * stride)
    for (let atom = 0; atom < n_atoms; atom++) {
      const [start, end, base] = [offsets[atom], offsets[atom + 1], atom * stride]
      for (let slot = start; slot < end; slot++) {
        const distance = distances[slot]
        if (!(distance > 0)) {
          fail(
            `sites ${atom} and ${neighbors[slot]} coincide (distance ${distance}), so their ` +
              `bond has no direction; remove duplicate sites first`,
          )
        }
        const unit_x = deltas[slot * 3] / distance
        const unit_y = deltas[slot * 3 + 1] / distance
        const unit_z = deltas[slot * 3 + 2] / distance
        legendre(unit_z, unit_z * unit_z, p_lm)
        let pow_re = 1 // (x + iy)^m
        let pow_im = 0
        for (let order = 0; order <= degree; order++) {
          const weight = norms[order] * p_lm[order]
          q_lm[base + 2 * order] += weight * pow_re
          q_lm[base + 2 * order + 1] += weight * pow_im
          const next_re = pow_re * unit_x - pow_im * unit_y
          pow_im = pow_re * unit_y + pow_im * unit_x
          pow_re = next_re
        }
      }
      if (end > start)
        for (let idx = base; idx < base + stride; idx++) q_lm[idx] /= end - start
    }
    // q̄_lm(i): mean of q_lm over the atom and its neighbors, theirs times the parity (periodic
    // images of a site carry that site's q_lm, so a small cell's self-images count like any other
    // neighbor)
    const bar_lm = q_lm.slice()
    for (let atom = 0; atom < n_atoms; atom++) {
      const base = atom * stride
      for (let slot = offsets[atom]; slot < offsets[atom + 1]; slot++) {
        const nb_base = neighbors[slot] * stride
        for (let idx = 0; idx < stride; idx++)
          bar_lm[base + idx] += parity * q_lm[nb_base + idx]
      }
      for (let idx = base; idx < base + stride; idx++) bar_lm[idx] /= n_neighbors[atom] + 1
    }
    const norm_l = (blocks: Float64Array) =>
      Float64Array.from({ length: n_atoms }, (_unused, atom) =>
        n_neighbors[atom] > 0
          ? Math.sqrt(dot_q_l(stride, blocks, atom * stride, blocks, atom * stride))
          : NaN,
      )
    const [q_l, q_l_bar] = [norm_l(q_lm), norm_l(bar_lm)]

    // Solid-like bonds: parity q_lm(i)·q_lm(j) > bond_threshold q_l(i) q_l(j); NaN (no neighbors)
    // or zero norms fail the comparison
    const n_solid_bonds = new Int32Array(n_atoms)
    const solid = new Uint8Array(n_atoms)
    let n_solid = 0
    for (let atom = 0; atom < n_atoms; atom++) {
      for (let slot = offsets[atom]; slot < offsets[atom + 1]; slot++) {
        const other = neighbors[slot]
        const dot = parity * dot_q_l(stride, q_lm, atom * stride, q_lm, other * stride)
        if (dot > bond_threshold * q_l[atom] * q_l[other]) n_solid_bonds[atom]++
      }
      solid[atom] = n_solid_bonds[atom] >= min_bonds ? 1 : 0
      n_solid += solid[atom]
    }
    return {
      cutoff,
      degree,
      q_l,
      q_l_bar,
      n_neighbors,
      n_solid_bonds,
      solid,
      min_solid_bonds: min_bonds,
      solid_fraction: n_solid / n_atoms,
    }
  }
  if (options.degree !== undefined) return classify(options.degree)
  if (median_neighbors > OPEN_SHELL_MAX) return classify(6)
  const octahedral = classify(4)
  if (median_neighbors > TETRAHEDRAL_SHELL_MAX) return octahedral
  // l = 3 vanishes on a centrosymmetric shell, so a sparse shell only gets it once it shows
  // tetrahedral order: a molten salt (MACE-MP-0 NaCl at 1290 K: 4 neighbors in the median, 0.4%
  // solid at either degree) keeps l = 4, at which the rock salt it freezes into reads solid
  const tetrahedral = classify(3)
  return tetrahedral.solid_fraction >=
    Math.max(octahedral.solid_fraction, MIN_TETRAHEDRAL_SOLID)
    ? tetrahedral
    : octahedral
}
