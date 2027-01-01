import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import {
  compute_lattice_params,
  create_cart_to_frac,
  create_frac_to_cart,
  mulberry32,
} from '#lib/math.ts'
import type { AnyStructure, Crystal } from '#lib/structure/index.ts'
import { make_site } from '#lib/structure/site.ts'
import { make_supercell } from '#lib/structure/supercell.ts'
import {
  compute_local_order,
  type LocalOrderOptions,
  neighbor_shell,
} from '#lib/structure-id/compute-local-order.ts'
import { describe, expect, test } from 'vite-plus/test'
import { max_abs_error } from '../numeric-helpers.ts'
import { cubic_matrix, make_crystal } from '../test-fixtures.ts'
import {
  BCC_LATTICE_CONST,
  FCC_LATTICE_CONST,
  fcc_nn_distance,
  make_bcc,
  make_diamond,
  make_fcc,
  make_hcp,
  make_rock_salt,
  make_sc,
  with_random_displacements,
} from './lattices.ts'

const FCC_NN = fcc_nn_distance()
const BCC_NN = (BCC_LATTICE_CONST * Math.sqrt(3)) / 2
const DIAMOND_NN = (5.431 * Math.sqrt(3)) / 4
const FCC_CUTOFF = 1.207 * FCC_NN // midway between the 1st (d) and 2nd (√2 d) shells
// fcc's reference q6 (Mickel et al., JCP 138, 044501 (2013), Table I)
const FCC_Q6 = 0.57452

const spread = (values: Iterable<number>): [number, number] => {
  let [low, high] = [Infinity, -Infinity]
  for (const value of values) [low, high] = [Math.min(low, value), Math.max(high, value)]
  return [low, high]
}
const constant = (count: number, value: number) => Array(count).fill(value)

// Sites at c >= c_from moved to uniform random positions in that part of the cell: an ideal gas
// (the most disordered "liquid" there is) at the crystal's number density
function gas_above(crystal: Crystal, seed: number, c_from = 0): Crystal {
  const random = mulberry32(seed)
  const to_cart = create_frac_to_cart(crystal.lattice.matrix)
  const sites = crystal.sites.map((site) => {
    if (site.abc[2] < c_from) return site
    const abc: Vec3 = [random(), random(), c_from + (1 - c_from) * random()]
    return { ...site, abc, xyz: to_cart(abc) }
  })
  return { ...crystal, sites }
}

describe(`Steinhardt order of ideal lattices`, () => {
  // Reference q4 and q6 of the nearest-neighbor shells (Mickel et al., Table I), quoted to 5
  // decimals. On an ideal lattice every atom sees the same exact shell, so the only error is the
  // 5-decimal rounding (<= 5e-6) plus f64 rounding of the bond directions (measured below
  // 1e-15), hence the 1e-5 tolerance. bcc's 8 + 6 values are the 14-atom 1st + 2nd shell, its
  // 8-atom first shell (a cube, like diamond's tetrahedron for even l) gives 0.50918, 0.62854.
  // oxfmt-ignore
  test.each([
    [`fcc`, make_fcc([3, 3, 3]), FCC_CUTOFF, 0.19094, FCC_Q6],
    [`hcp`, make_hcp([3, 3, 3]), 1.2 * 3.209, 0.09722, 0.48476],
    [`bcc 8 nn`, make_bcc([3, 3, 3]), 1.1 * BCC_NN, 0.50918, 0.62854],
    [`bcc 8 + 6 nn`, make_bcc([3, 3, 3]), 1.3 * BCC_NN, 0.03637, 0.51069],
    [`sc`, make_sc([3, 3, 3]), 1.2 * 3.35, 0.76376, 0.35355],
    [`diamond`, make_diamond([2, 2, 2]), 1.3 * DIAMOND_NN, 0.50918, 0.62854],
  ] as const)(
    `%s: q4, q6 and their q̄ match the reference, every atom solid`,
    (_name, crystal, cutoff, q4, q6) => {
      for (const [degree, reference] of [[4, q4], [6, q6]] as const) {
        const result = compute_local_order(crystal, { cutoff, degree })
        expect(result.degree).toBe(degree)
        // every atom has the same q_lm, so averaging over neighbors changes nothing
        for (const values of [result.q_l, result.q_l_bar])
          expect(max_abs_error(values, constant(crystal.sites.length, reference))).toBeLessThan(1e-5)
      }
      // diamond's tetrahedron is its own inverse only at even l: at l = 3 the two sublattices
      // carry opposite q_3m (q3 = √5/3 exactly, measured error 1e-16), which the parity sign in
      // q̄ and in the bond product undoes (without it q̄3 = 3/5 q3 and no bond is solid-like)
      if (_name === `diamond`) {
        const at_l3 = compute_local_order(crystal, { cutoff, degree: 3 })
        const tetrahedron_q3 = constant(64, Math.sqrt(5) / 3)
        for (const values of [at_l3.q_l, at_l3.q_l_bar])
          expect(max_abs_error(values, tetrahedron_q3)).toBeLessThan(1e-12)
        expect(at_l3.n_solid_bonds).toStrictEqual(at_l3.n_neighbors)
      }
      const result = compute_local_order(crystal, { cutoff })
      // every bond of an ideal lattice is solid-like, so the default label (a strict majority of
      // the shell) calls every atom solid, the 6-neighbor sc included...
      expect(result.cutoff).toBe(cutoff)
      expect(result.n_solid_bonds).toStrictEqual(result.n_neighbors)
      expect(result.min_solid_bonds).toBe(Math.floor(result.n_neighbors[0] / 2) + 1)
      expect(result.solid_fraction).toBe(1)
      // ...while an explicit count wins: one bond more than the shell holds is out of reach
      const strict = compute_local_order(crystal, {
        cutoff,
        min_solid_bonds: result.n_neighbors[0] + 1,
      })
      expect(strict.solid_fraction).toBe(0)
    },
  )

  test.each([4, 6] as const)(`l = %i: two bonds obey the addition theorem`, (degree) => {
    // An atom with bonds along unit vectors a, b at angle γ has Σ_m |q_lm|² =
    // (2l+1)/(4π)·(2 + 2 P_l(cos γ))/4, so q_l = sqrt((1 + P_l(cos γ))/2): pins the Y_lm
    // normalization, the m < 0 doubling and the conjugate in the dot product at once. Seeded
    // random directions, the first along +z (the pole, where x + iy = 0).
    const legendre = (order_l: number, cos: number): number => {
      let [before, current] = [1, cos]
      for (let order = 1; order < order_l; order++)
        [before, current] = [
          current,
          ((2 * order + 1) * cos * current - order * before) / (order + 1),
        ]
      return current
    }
    const random = mulberry32(17)
    const unit_vector = (): Vec3 => {
      const [cos_theta, phi] = [2 * random() - 1, 2 * Math.PI * random()]
      const sin_theta = Math.sqrt(1 - cos_theta ** 2)
      return [sin_theta * Math.cos(phi), sin_theta * Math.sin(phi), cos_theta]
    }
    let worst = 0
    for (let trial = 0; trial < 50; trial++) {
      const [bond_a, bond_b]: Vec3[] = [trial === 0 ? [0, 0, 1] : unit_vector(), unit_vector()]
      const sites = [[0, 0, 0], bond_a, bond_b].map((xyz) =>
        make_site(`Cu`, xyz as Vec3, xyz as Vec3, `Cu`),
      )
      const { q_l } = compute_local_order(
        { sites },
        { cutoff: 1.5, min_solid_bonds: 1, degree },
      )
      const cos_gamma = bond_a.reduce((sum, coord, axis) => sum + coord * bond_b[axis], 0)
      const expected = Math.sqrt((1 + legendre(degree, cos_gamma)) / 2)
      worst = Math.max(worst, Math.abs(q_l[0] - expected))
    }
    // measured max |Δ| ~1e-15; 1e-12 leaves room for the roundings
    expect(worst).toBeLessThan(1e-12)
  })
})

// A 6x6 sheet in 20 Å of vacuum: its atoms are 0.49 mean spacings apart, not 0.87 and up
const make_graphene = (): Crystal => {
  const lattice_const = 1.42 * Math.sqrt(3)
  const matrix: Matrix3x3 = [
    [lattice_const, 0, 0],
    [-lattice_const / 2, 1.5 * 1.42, 0],
    [0, 0, 20],
  ]
  const unit_cell = make_crystal(matrix, [
    [`C`, [1 / 3, 2 / 3, 0.5]],
    [`C`, [2 / 3, 1 / 3, 0.5]],
  ])
  return make_supercell(unit_cell, `6x6x1`)
}

describe(`neighbor_shell`, () => {
  // Ideal and with uniform per-axis noise up to 10% of d (seed 3), every lattice is cut between
  // the same two shells: the smoothing, not the temperature, decides that bcc's 8 + 6 neighbors
  // at d and 1.155 d are one shell, so a run starting from a cold lattice keeps the shell of its
  // hot frames (a cold bcc cut at 1.08 d classified 0.1 d frames only 73% solid). A thermal frame
  // classified with the ideal lattice's radius stays all solid (measured >= 0.9 for sc at 0.1 d,
  // 1 elsewhere) under the default min_solid_bonds, a strict majority of the median shell (a
  // fixed 7 labeled every sc and diamond atom liquid) and the default degree, 3 for diamond's
  // tetrahedral shell and 4 for sc's octahedral one.
  // oxfmt-ignore
  test.each([
    // name, crystal, d, cutoff / d between, neighbors, default min_solid_bonds, degree
    [`fcc`, make_fcc([4, 4, 4]), FCC_NN, [1.1, 1.38], 12, 7, 6],
    [`hcp`, make_hcp([4, 4, 3]), 3.209, [1.1, 1.38], 12, 7, 6],
    [`bcc 8 + 6 nn`, make_bcc([5, 5, 5]), BCC_NN, [1.2, 1.55], 14, 8, 6],
    [`diamond`, make_diamond(), DIAMOND_NN, [1.1, 1.55], 4, 3, 3],
    [`graphene`, make_graphene(), 1.42, [1.1, 1.73], 3, 2, 3],
    [`sc (rock salt, species aside)`, make_sc([5, 5, 5]), 3.35, [1.1, 1.35], 6, 4, 4],
  ] as const)(
    `%s: ideal and thermal frames are cut after the same shell`,
    (_name, crystal, nn, [low, high], n_shell, min_solid_bonds, degree) => {
      const ideal_cutoff = neighbor_shell(crystal).cutoff
      for (const amplitude of [0, 0.05, 0.1]) {
        const frame = with_random_displacements(crystal, amplitude * nn, 3)
        // the default cutoff is this radius, so the shell is the nearest neighbors
        const { cutoff, n_neighbors } = compute_local_order(frame)
        expect(cutoff).toBe(neighbor_shell(frame).cutoff)
        expect(cutoff / nn).toBeGreaterThan(low)
        expect(cutoff / nn).toBeLessThan(high)
        const mean_neighbors = n_neighbors.reduce((sum, count) => sum + count, 0) / n_neighbors.length
        expect(Math.round(mean_neighbors)).toBe(n_shell)
        if (amplitude === 0) expect(spread(n_neighbors)).toStrictEqual([n_shell, n_shell])
        const cold = compute_local_order(frame, { cutoff: ideal_cutoff })
        expect(cold.min_solid_bonds).toBe(min_solid_bonds)
        expect(cold.degree).toBe(degree)
        expect(cold.solid_fraction).toBeGreaterThanOrEqual(amplitude < 0.1 ? 1 : 0.9)
      }
    },
  )

  // Vacuum inflates the mean spacing (V/N)^(1/3): a cube of 108 fcc atoms in a box 3x its edge
  // has s = 2.67 d, so the first-peak search started past 0.6 s = 1.6 d and cut at 6.6 d (every
  // atom a neighbor of every other, none solid) before s was capped by the 4th-neighbor distance.
  // A 1-atom primitive cell, all of whose neighbors are its own images, gets the same shell.
  const half = FCC_LATTICE_CONST / 2
  const primitive: Matrix3x3 = [
    [0, half, half],
    [half, 0, half],
    [half, half, 0],
  ]
  const box: Matrix3x3 = [0, 1, 2].map((axis) =>
    [0, 1, 2].map((col) => (col === axis ? 9 * FCC_LATTICE_CONST : 0)),
  ) as Matrix3x3
  test.each([
    [`fcc cube in a box of vacuum`, { ...make_fcc([3, 3, 3]), lattice: { matrix: box } }],
    [
      `1-atom fcc primitive cell`,
      { sites: [make_site(`Cu`, [0, 0, 0], [0, 0, 0], `Cu`)], lattice: { matrix: primitive } },
    ],
  ])(`%s: cut after the nearest neighbors`, (_name, { sites, lattice: { matrix } }) => {
    const lattice = {
      matrix,
      pbc: [true, true, true] as const,
      ...compute_lattice_params(matrix),
    }
    const { cutoff } = neighbor_shell({ sites, lattice })
    expect(cutoff / FCC_NN).toBeGreaterThan(1.1)
    expect(cutoff / FCC_NN).toBeLessThan(1.38)
  })

  test(`an ideal gas has no first peak`, () => {
    // Its g(r) has no peak 4 standard deviations of its own shot noise above 1 past 0.6 s; noise
    // in the few pairs at shorter range would pass for one (measured: all 120 of these boxes
    // throw, while peaks in r < 0.6 s gave 14-40 of 40 boxes a radius). A 32-atom box still gets
    // one in ~5% of seeds, a 4-atom box (a crystal with a random basis) nearly always.
    for (const n_cells of [3, 4, 5]) {
      for (let seed = 1; seed <= 40; seed++) {
        const gas = gas_above(make_fcc([n_cells, n_cells, n_cells]), seed)
        expect(() => neighbor_shell(gas)).toThrow(/no first peak 4 standard deviations/)
      }
    }
  })
})

describe(`invariances`, () => {
  test(`per-atom values are invariant under a rigid rotation`, () => {
    // Perturbed so environments differ from atom to atom (an ideal lattice would make this
    // vacuous). Rotation (Rz(0.7) Rx(2.1), off every lattice axis) changes each bond vector by
    // O(eps) rounding only: measured max |Δ| ~1e-15, far below the 1e-12 bound and the spread.
    const crystal = with_random_displacements(make_fcc([3, 3, 3]), 0.08 * FCC_NN, 11)
    const [cos_a, cos_b, sin_a, sin_b] = [Math.cos, Math.sin].flatMap((trig) => [
      trig(0.7),
      trig(2.1),
    ])
    const rotation: Matrix3x3 = [
      [cos_a, -sin_a * cos_b, sin_a * sin_b],
      [sin_a, cos_a * cos_b, -cos_a * sin_b],
      [0, sin_b, cos_b],
    ]
    const rotate = (vec: Vec3) =>
      rotation.map((row) => row[0] * vec[0] + row[1] * vec[1] + row[2] * vec[2]) as Vec3
    const matrix = crystal.lattice.matrix.map(rotate) as Matrix3x3
    const rotated: Crystal = {
      sites: crystal.sites.map((site) => ({ ...site, xyz: rotate(site.xyz) })),
      lattice: { ...crystal.lattice, matrix, ...compute_lattice_params(matrix) },
    }
    const [plain, turned] = [crystal, rotated].map((structure) =>
      compute_local_order(structure, { cutoff: FCC_CUTOFF }),
    )
    expect(max_abs_error(turned.q_l, plain.q_l)).toBeLessThan(1e-12)
    expect(max_abs_error(turned.q_l_bar, plain.q_l_bar)).toBeLessThan(1e-12)
    expect(turned.n_solid_bonds).toStrictEqual(plain.n_solid_bonds)
    const [low, high] = spread(plain.q_l)
    expect(high - low).toBeGreaterThan(0.01)
  })

  // A skewed triclinic cell of fcc: its primitive vectors with the third replaced by
  // a3 + 2 a1 + a2, a unimodular change of basis (the same lattice, cell angles far from 90°),
  // 4 cells per axis
  const half = FCC_LATTICE_CONST / 2
  const [a1, a2, a3]: Vec3[] = [
    [0, half, half],
    [half, 0, half],
    [half, half, 0],
  ]
  const skewed_a3 = a3.map((coord, axis) => coord + 2 * a1[axis] + a2[axis]) as Vec3
  const skewed_matrix = [a1, a2, skewed_a3].map((row) =>
    row.map((coord) => 4 * coord),
  ) as Matrix3x3
  const to_cart = create_frac_to_cart(skewed_matrix)
  const skewed: Crystal = {
    sites: Array.from({ length: 64 }, (_unused, idx) => {
      const abc = [idx % 4, Math.floor(idx / 4) % 4, Math.floor(idx / 16)].map(
        (count) => count / 4,
      ) as Vec3
      return make_site(`Cu`, abc, to_cart(abc), `Cu`)
    }),
    lattice: {
      matrix: skewed_matrix,
      pbc: [true, true, true],
      ...compute_lattice_params(skewed_matrix),
    },
  }
  // make_fcc puts a third of its atoms on the a = 0, b = 0 or c = 0 faces; shifting every atom
  // by -(1/2 - 1e-9) cells parks the rest just inside the opposite faces
  const cubic = make_fcc([3, 3, 3])
  const to_frac = create_cart_to_frac(cubic.lattice.matrix)
  const [row_a, row_b, row_c] = cubic.lattice.matrix
  const shifted: Crystal = {
    ...cubic,
    sites: cubic.sites.map((site) => {
      const xyz = site.xyz.map(
        (coord, axis) => coord - (0.5 - 1e-9) * (row_a[axis] + row_b[axis] + row_c[axis]),
      ) as Vec3
      return { ...site, xyz, abc: to_frac(xyz) }
    }),
  }
  test.each([
    [`cubic`, cubic],
    [`atoms on and just inside the cell faces`, shifted],
    [`skewed triclinic cell`, skewed],
  ])(`%s: every atom finds its 12 periodic neighbors`, (_name, crystal) => {
    expect(skewed.lattice.beta).toBeLessThan(30) // measured 25.2°, alpha 41.1°: far from cubic
    for (const cutoff of [undefined, FCC_CUTOFF]) {
      const { n_neighbors, q_l } = compute_local_order(crystal, { cutoff })
      expect(spread(n_neighbors)).toStrictEqual([12, 12])
      expect(max_abs_error(q_l, constant(crystal.sites.length, FCC_Q6))).toBeLessThan(1e-5)
    }
  })

  test(`without periodicity the atoms at the free surfaces lose neighbors`, () => {
    const open = compute_local_order(cubic, { cutoff: FCC_CUTOFF, pbc: [false, false, false] })
    expect(spread(open.n_neighbors)[0]).toBeLessThan(12)
    expect(open.solid_fraction).toBeLessThan(1)
  })
})

describe(`solid/liquid classification`, () => {
  test(`a thermal crystal slab under an ideal gas reads solid below, liquid above`, () => {
    // Crystal (0.06 d noise) at c < 1/2, gas above. Only the ~1-shell-thick layers at the two
    // interfaces (c = 1/2 and the periodic c = 0) are ambiguous: 2 x 1.2 d of the 5.7 a slab is
    // ~10% of atoms, so the fraction must land in 0.5 ± 0.1.
    const crystal = with_random_displacements(make_fcc([4, 4, 8]), 0.06 * FCC_NN, 7)
    const slab = gas_above(crystal, 21, 0.5)
    const result = compute_local_order(slab, { cutoff: FCC_CUTOFF })
    expect(result.solid_fraction).toBeGreaterThan(0.4)
    expect(result.solid_fraction).toBeLessThan(0.6)
    const in_layer = (low: number, high: number) =>
      slab.sites.flatMap((site, idx) => (site.abc[2] > low && site.abc[2] < high ? [idx] : []))
    // the labels sit where the crystal is
    const crystal_atoms = in_layer(-1, 0.4)
    const n_solid = crystal_atoms.filter((idx) => result.solid[idx] === 1).length
    expect(n_solid / crystal_atoms.length).toBeGreaterThan(0.95)
    // q̄6 separates the bulk of the two phases completely, q6 does not
    const [crystal_bulk, gas_bulk] = [in_layer(0.12, 0.38), in_layer(0.62, 0.88)]
    const bulk_spread = (values: Float64Array, atoms: number[]) =>
      spread(atoms.map((idx) => values[idx]))
    expect(result.degree).toBe(6)
    expect(bulk_spread(result.q_l_bar, gas_bulk)[1]).toBeLessThan(
      bulk_spread(result.q_l_bar, crystal_bulk)[0],
    )
    expect(bulk_spread(result.q_l, gas_bulk)[1]).toBeGreaterThan(
      bulk_spread(result.q_l, crystal_bulk)[0],
    )
  })

  // Gaussian noise of σ per axis (RMS 1.73 σ): σ = 0.07 d is the Lindemann level at melting
  const with_gaussian_noise = (crystal: Crystal, sigma: number, seed: number): Crystal => {
    const random = mulberry32(seed)
    const to_frac = create_cart_to_frac(crystal.lattice.matrix)
    const gaussian = () =>
      Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
    const sites = crystal.sites.map((site) => {
      const xyz = site.xyz.map((coord) => coord + sigma * gaussian()) as Vec3
      return { ...site, xyz, abc: to_frac(xyz) }
    })
    return { ...crystal, sites }
  }
  const rock_salt = make_rock_salt()
  // Thermal open lattices: at l = 6 thermal noise scrambles the octahedral shell of sc and rock
  // salt (measured over 3 seeds of 1000-atom cells: 97%, 42%, 4% solid at σ = 0.05, 0.07,
  // 0.09 d; rock salt on its unlike shell 60%, up to 72% in these 216-atom cells, at 0.07 d),
  // while at l = 4 they stay solid (100%, 100%, 97%). Diamond's tetrahedral shell
  // carries its signal at l = 3 (q3 = 0.75, q4 = 0.51, q6 = 0.63): measured over 3 seeds of
  // 216-atom cells at σ = 0.07 / 0.09 / 0.11 d, 99.5-100% / 98.6-99.5% / 93-97% solid at l = 3,
  // 97-99% / 76-87% / 45-55% at l = 4 and 90-94% / 46-63% / 14-29% at l = 6. A MACE-MP-0 Si
  // crystal at 1518 K (0.9 T_m, correlated motion, RMS displacement 0.10 d per axis) reads 99%
  // solid at l = 3 and 66% at l = 4. Bounds leave room for 216-atom cells.
  // The shell is the ideal lattice's, as a run's cold frame 1 resolves it.
  // oxfmt-ignore
  test.each([
    // name, σ / d, crystal, d, default degree, its min solid fraction, next degree up, its max
    [`sc`, 0.07, make_sc([6, 6, 6]), 3.35, 4, 0.95, 6, 0.6],
    [`sc`, 0.09, make_sc([6, 6, 6]), 3.35, 4, 0.9, 6, 0.2],
    [`rock salt`, 0.07, rock_salt, 2.82, 4, 0.95, 6, 0.75],
    [`diamond`, 0.07, make_diamond(), DIAMOND_NN, 3, 0.98, 4, 1],
    [`diamond`, 0.09, make_diamond(), DIAMOND_NN, 3, 0.95, 4, 0.9],
    [`diamond`, 0.11, make_diamond(), DIAMOND_NN, 3, 0.9, 4, 0.6],
  ] as const)(
    `%s with Gaussian noise σ = %s d reads solid at the default degree`,
    (_name, sigma, crystal, nn, degree, min_fraction, next_degree, max_next_fraction) => {
      const shell = neighbor_shell(crystal)
      for (const seed of [1, 2]) {
        const frame = with_gaussian_noise(crystal, sigma * nn, seed)
        const result = compute_local_order(frame, shell)
        expect(result.degree).toBe(degree)
        expect(result.solid_fraction).toBeGreaterThanOrEqual(min_fraction)
        const at_next = compute_local_order(frame, { ...shell, degree: next_degree })
        expect(at_next.solid_fraction).toBeLessThanOrEqual(max_next_fraction)
      }
    },
  )

  // Rock salt's first shell is its 6 unlike neighbors at d. The species-blind g(r) dilutes their
  // peak with the like pairs (MACE-MP-0 NaCl, 512 atoms: 1.50-1.56 at 967 K, 1.29-1.37 molten,
  // below the 1.5 once required yet far above the shot noise of its pair count) and has its
  // minimum at 1.2 d, where the like pairs at √2 d start: cut there, hot rock salt loses unlike
  // neighbors (measured 96-97% and 87-90% solid at σ = 0.09 and 0.1 d). The unlike-pair g(r)
  // falls to its own minimum at 1.37-1.4 d (100% and 99%; the MD crystal 95.5% -> 99.2%).
  test.each([
    [0.09, 0.99, 0.85],
    [0.1, 0.98, 0.8],
  ])(
    `hot rock salt (σ = %s d) is classified on its unlike neighbors`,
    (sigma, min_fraction, min_blind) => {
      for (const seed of [1, 2]) {
        const frame = with_gaussian_noise(rock_salt, sigma * 2.82, seed)
        const result = compute_local_order(frame)
        expect(result).toMatchObject({ neighbors: `unlike`, degree: 4, min_solid_bonds: 4 })
        expect(result.cutoff / 2.82).toBeGreaterThan(1.3)
        expect(result.cutoff / 2.82).toBeLessThan(1.45)
        expect(result.n_neighbors.toSorted()[result.n_neighbors.length >> 1]).toBe(6)
        expect(result.solid_fraction).toBeGreaterThan(min_fraction)
        const blind = compute_local_order(frame, { neighbors: `all` })
        expect(blind.cutoff / 2.82).toBeGreaterThan(1.1)
        expect(blind.cutoff / 2.82).toBeLessThan(1.35)
        expect(blind.solid_fraction).toBeGreaterThan(min_blind)
        expect(blind.solid_fraction).toBeLessThan(result.solid_fraction - 0.02)
        // the rule holds under a caller's cutoff, but needs a cell to read g(r) in
        const cutoff = 1.2 * 2.82
        expect(compute_local_order(frame, { cutoff }).neighbors).toBe(`unlike`)
        expect(compute_local_order({ sites: frame.sites }, { cutoff }).neighbors).toBe(`all`)
      }
    },
  )

  // Ordered metallic alloys keep every neighbor: like and unlike atoms share the first shell
  // (the like-pair g(r) at the unlike peak is 1.8-3.4 in MACE-MP-0 CuAu and Cu3Au, 0.02-0.08 in
  // NaCl), so they are classified exactly as the same positions of one species. On unlike
  // neighbors alone L1_2's Cu atoms would keep 4 of 12 and read liquid.
  test.each([
    [`L1_0 CuAu`, [`Au`, `Cu`, `Cu`, `Au`], [8, 8], 1],
    [`L1_2 Cu3Au`, [`Au`, `Cu`, `Cu`, `Cu`], [4, 12], 0],
  ] as const)(`%s stays species-blind`, (_name, elements, unlike_shell, unlike_fraction) => {
    const [alloy, metal] = [[...elements], undefined].map((species) =>
      with_gaussian_noise(make_fcc([3, 3, 3], undefined, species), 0.05 * FCC_NN, 1),
    )
    const result = compute_local_order(alloy)
    expect(result).toMatchObject({ neighbors: `all`, degree: 6, solid_fraction: 1 })
    expect(result).toStrictEqual(compute_local_order(metal))
    const unlike = compute_local_order(alloy, { neighbors: `unlike`, cutoff: FCC_CUTOFF })
    expect(spread(unlike.n_neighbors)).toStrictEqual(unlike_shell)
    expect(unlike.solid_fraction).toBe(unlike_fraction)
  })

  // An ideal gas (more disordered than any liquid; an EMT Cu liquid measured 0-0.4% solid at
  // degrees 4 and 6) cut at a 6-neighbor shell, where the default degree is 4, or a 12-neighbor
  // one (degree 6): measured 0.05% and 0% solid over ten 864-atom boxes. Cut at a 4-neighbor
  // shell it shows no tetrahedral order (0.1-0.5% solid at l = 3 over five boxes), so it keeps
  // l = 4 like molten NaCl, whose median atom has 4 neighbors: resolved to l = 3, a run's liquid
  // frame 1 would label the rock salt it freezes into (centrosymmetric shells, q3 = 0) liquid.
  test.each([
    [0.877, 4],
    [0.99, 4],
    [1.26, 6],
  ] as const)(`an ideal gas cut at %s d stays liquid at degree %i`, (cutoff_nn, degree) => {
    for (const seed of [5, 6, 7]) {
      const result = compute_local_order(gas_above(make_fcc([5, 5, 5]), seed), {
        cutoff: cutoff_nn * FCC_NN,
      })
      expect(result.degree).toBe(degree)
      expect(result.solid_fraction).toBeLessThan(0.02)
    }
  })

  const fcc = make_fcc([2, 2, 2])
  const molecule = { sites: fcc.sites }
  const duplicated = { ...fcc, sites: [...fcc.sites, { ...fcc.sites[0] }] }
  const liquid_chain = (() => {
    const random = mulberry32(1)
    let x_pos = 0
    const xs = Array.from(
      { length: 8000 },
      () => (x_pos += FCC_NN * (1 + 0.36 * (2 * random() - 1))),
    )
    const matrix = cubic_matrix(x_pos + 10)
    const sites = xs.map((x_coord) =>
      make_site(
        `Ar`,
        [x_coord / matrix[0][0], 0.5, 0.5],
        [x_coord, matrix[0][0] / 2, matrix[0][0] / 2],
        `Ar`,
      ),
    )
    return {
      sites,
      lattice: { matrix, pbc: [true, true, true] as const, ...compute_lattice_params(matrix) },
    }
  })()
  test.each([
    [fcc, { bond_threshold: 1 }, /bond_threshold must lie in \(-1, 1\), got 1/],
    [fcc, { min_solid_bonds: 0 }, /min_solid_bonds must be a positive integer, got 0/],
    [fcc, { min_solid_bonds: 2.5 }, /min_solid_bonds must be a positive integer, got 2.5/],
    [fcc, { cutoff: -1 }, /cutoff must be a positive finite number, got -1/],
    [{ sites: [] }, {}, /structure has no sites/],
    [duplicated, { cutoff: FCC_CUTOFF }, /sites 0 and 32 coincide/],
    [molecule, {}, /pass a cutoff instead/],
    // a cutoff inside the nearest-neighbor distance would label the few close pairs solid
    [fcc, { cutoff: 0.9 * FCC_NN }, /median atom has 0 neighbors within 2.3 Å, too few/],
    // so hot (0.15-0.17 d per axis) the 1st shell's g(r) peak sinks into the noise: the taller
    // 2nd-shell peak (cut at 1.93 d in sc, 2.19 d in diamond, ~28 neighbors) must not pass for it
    [with_random_displacements(make_sc([5, 5, 5]), 0.5, 3), {}, /no first peak 4 standard/],
    [with_random_displacements(make_diamond(), 0.4, 3), {}, /no first peak 4 standard/],
    // a 1D liquid in vacuum (spacings d ± 36% at random): its shells blur with distance while
    // g(r), the pair density over 4πr², drops as 1/r², so past the 2nd-neighbor peak it falls
    // all the way out (measured: every one of 10 seeds at ± 34-38%; ± 32% has a minimum)
    [liquid_chain, {}, /g\(r\) keeps falling out to 1[56]\.\d+ Å/],
  ] satisfies [AnyStructure, LocalOrderOptions, RegExp][])(
    `rejects %#: %o`,
    (structure, options, message) => {
      expect(() => compute_local_order(structure, options)).toThrow(message)
    },
  )

  test(`rejects a degree other than 3, 4 or 6`, () => {
    // @ts-expect-error only 3, 4 and 6 are implemented
    expect(() => compute_local_order(fcc, { degree: 8 })).toThrow(
      /degree must be one of 3, 4, 6, got 8/,
    )
  })

  test(`a molecule without a cell works with an explicit cutoff`, () => {
    // no periodic images: each atom counts only the cube's own atoms within the cutoff, from 3
    // at a corner to a full 12 inside
    const { n_neighbors, solid } = compute_local_order(molecule, { cutoff: FCC_CUTOFF })
    const in_cutoff = molecule.sites.map(
      ({ xyz }) =>
        molecule.sites.filter((other) => {
          const distance = Math.hypot(...xyz.map((coord, axis) => coord - other.xyz[axis]))
          return distance > 0 && distance < FCC_CUTOFF
        }).length,
    )
    expect([...n_neighbors]).toStrictEqual(in_cutoff)
    expect(spread(n_neighbors)).toStrictEqual([3, 12])
    expect(solid).toHaveLength(32)
  })
})
