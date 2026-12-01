import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import {
  compute_lattice_params,
  create_cart_to_frac,
  create_frac_to_cart,
  mulberry32,
} from '#lib/math.ts'
import type { AnyStructure, Crystal } from '#lib/structure/index.ts'
import { make_site } from '#lib/structure/site.ts'
import {
  compute_local_order,
  type LocalOrderOptions,
  rdf_first_minimum,
} from '#lib/structure-id/compute-local-order.ts'
import { describe, expect, test } from 'vite-plus/test'
import { max_abs_error } from '../numeric-helpers.ts'
import {
  BCC_LATTICE_CONST,
  FCC_LATTICE_CONST,
  fcc_nn_distance,
  make_bcc,
  make_diamond,
  make_fcc,
  make_hcp,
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
  // Reference q6 of the nearest-neighbor shells (Mickel et al., Table I), quoted to 5 decimals.
  // On an ideal lattice every atom sees the same exact shell, so the only error is the
  // 5-decimal rounding (<= 5e-6) plus f64 rounding of the bond directions (measured below
  // 1e-15), hence the 1e-5 tolerance. bcc's 0.51069 is the 14-atom 1st + 2nd shell, its 8-atom
  // first shell alone gives 0.62854.
  test.each([
    [`fcc`, make_fcc([3, 3, 3]), FCC_CUTOFF, FCC_Q6],
    [`hcp`, make_hcp([3, 3, 3]), 1.2 * 3.209, 0.48476],
    [`bcc 8 nn`, make_bcc([3, 3, 3]), 1.1 * BCC_NN, 0.62854],
    [`bcc 8 + 6 nn`, make_bcc([3, 3, 3]), 1.3 * BCC_NN, 0.51069],
    [`sc`, make_sc([3, 3, 3]), 1.2 * 3.35, 0.35355],
  ] as const)(
    `%s: q6 and q̄6 match the reference, every atom solid`,
    (_name, crystal, cutoff, q6) => {
      const result = compute_local_order(crystal, { cutoff })
      const n_atoms = crystal.sites.length
      // every atom has the same q_6m, so averaging over neighbors changes nothing
      for (const values of [result.q6, result.q6_bar])
        expect(max_abs_error(values, constant(n_atoms, q6))).toBeLessThan(1e-5)
      // every bond of an ideal lattice is solid-like, so the default label (a strict majority of
      // the shell) calls every atom solid, the 6-neighbor sc included...
      expect(result.cutoff).toBe(cutoff)
      expect(result.n_solid_bonds).toEqual(result.n_neighbors)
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

  test(`two bonds obey the addition theorem`, () => {
    // An atom with bonds along unit vectors a, b at angle γ has Σ_m |q_6m|² =
    // 13/(4π)·(2 + 2 P_6(cos γ))/4, so q6 = sqrt((1 + P_6(cos γ))/2): pins the Y_6m
    // normalization, the m < 0 doubling and the conjugate in the dot product at once. Seeded
    // random directions, the first along +z (the pole, where x + iy = 0).
    const legendre = (degree: number, cos: number): number => {
      let [before, current] = [1, cos]
      for (let order = 1; order < degree; order++)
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
      const { q6 } = compute_local_order({ sites }, { cutoff: 1.5, min_solid_bonds: 1 })
      const cos_gamma = bond_a.reduce((sum, coord, axis) => sum + coord * bond_b[axis], 0)
      const expected = Math.sqrt((1 + legendre(6, cos_gamma)) / 2)
      worst = Math.max(worst, Math.abs(q6[0] - expected))
    }
    // measured max |Δ| ~1e-15; 1e-12 leaves room for the roundings
    expect(worst).toBeLessThan(1e-12)
  })
})

describe(`rdf_first_minimum`, () => {
  // Ideal and with uniform per-axis noise up to 10% of d (seed 3), every lattice is cut between
  // the same two shells: the smoothing, not the temperature, decides that bcc's 8 + 6 neighbors
  // at d and 1.155 d are one shell, so a run starting from a cold lattice keeps the shell of its
  // hot frames (a cold bcc cut at 1.08 d classified 0.1 d frames only 73% solid). A thermal frame
  // classified with the ideal lattice's radius stays all solid (measured >= 0.9 for sc at 0.1 d,
  // 1 elsewhere) under the default min_solid_bonds, a strict majority of the median shell (a
  // fixed 7 labeled every sc and diamond atom liquid).
  // oxfmt-ignore
  test.each([
    // name, crystal, d, cutoff / d between, neighbors, default min_solid_bonds
    [`fcc`, make_fcc([4, 4, 4]), FCC_NN, [1.1, 1.38], 12, 7],
    [`hcp`, make_hcp([4, 4, 3]), 3.209, [1.1, 1.38], 12, 7],
    [`bcc 8 + 6 nn`, make_bcc([5, 5, 5]), BCC_NN, [1.2, 1.55], 14, 8],
    [`diamond`, make_diamond(), DIAMOND_NN, [1.1, 1.55], 4, 3],
    [`sc (rock salt, species aside)`, make_sc([5, 5, 5]), 3.35, [1.1, 1.35], 6, 4],
  ] as const)(
    `%s: ideal and thermal frames are cut after the same shell`,
    (_name, crystal, nn, [low, high], n_shell, min_solid_bonds) => {
      const ideal_cutoff = rdf_first_minimum(crystal)
      for (const amplitude of [0, 0.05, 0.1]) {
        const frame = with_random_displacements(crystal, amplitude * nn, 3)
        // the default cutoff is this radius, so the shell is the nearest neighbors
        const { cutoff, n_neighbors } = compute_local_order(frame)
        expect(cutoff).toBe(rdf_first_minimum(frame))
        expect(cutoff / nn).toBeGreaterThan(low)
        expect(cutoff / nn).toBeLessThan(high)
        const mean_neighbors = n_neighbors.reduce((sum, count) => sum + count, 0) / n_neighbors.length
        expect(Math.round(mean_neighbors)).toBe(n_shell)
        if (amplitude === 0) expect(spread(n_neighbors)).toEqual([n_shell, n_shell])
        const cold = compute_local_order(frame, { cutoff: ideal_cutoff })
        expect(cold.min_solid_bonds).toBe(min_solid_bonds)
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
    const cutoff = rdf_first_minimum({ sites, lattice })
    expect(cutoff / FCC_NN).toBeGreaterThan(1.1)
    expect(cutoff / FCC_NN).toBeLessThan(1.38)
  })

  test(`an ideal gas has no first peak`, () => {
    // Its g(r) has no peak above 1.5 past 0.6 s; noise in the few pairs at shorter range would
    // pass for one (measured: all 120 of these boxes throw, while peaks in r < 0.6 s gave 14-40 of
    // 40 boxes a radius). A 32-atom box still gets one in ~5% of seeds, a 4-atom box (a crystal
    // with a random basis) nearly always.
    for (const n_cells of [3, 4, 5]) {
      for (let seed = 1; seed <= 40; seed++) {
        const gas = gas_above(make_fcc([n_cells, n_cells, n_cells]), seed)
        expect(() => rdf_first_minimum(gas)).toThrow(/no first peak above 1.5/)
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
    expect(max_abs_error(turned.q6, plain.q6)).toBeLessThan(1e-12)
    expect(max_abs_error(turned.q6_bar, plain.q6_bar)).toBeLessThan(1e-12)
    expect(turned.n_solid_bonds).toEqual(plain.n_solid_bonds)
    const [low, high] = spread(plain.q6)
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
      const { n_neighbors, q6 } = compute_local_order(crystal, { cutoff })
      expect(spread(n_neighbors)).toEqual([12, 12])
      expect(max_abs_error(q6, constant(crystal.sites.length, FCC_Q6))).toBeLessThan(1e-5)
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
    expect(bulk_spread(result.q6_bar, gas_bulk)[1]).toBeLessThan(
      bulk_spread(result.q6_bar, crystal_bulk)[0],
    )
    expect(bulk_spread(result.q6, gas_bulk)[1]).toBeGreaterThan(
      bulk_spread(result.q6, crystal_bulk)[0],
    )
  })

  const fcc = make_fcc([2, 2, 2])
  const molecule = { sites: fcc.sites }
  const duplicated = { ...fcc, sites: [...fcc.sites, { ...fcc.sites[0] }] }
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
    // so hot (0.15 d per axis) the 1st shell's g(r) peak sinks below 1.5: the taller 2nd-shell
    // peak (cut at 1.93 d in sc, 2.19 d in diamond, ~28 neighbors) must not pass for it
    [with_random_displacements(make_sc([5, 5, 5]), 0.5, 3), {}, /no first peak above 1.5/],
    [with_random_displacements(make_diamond(), 0.35, 3), {}, /no first peak above 1.5/],
  ] satisfies [AnyStructure, LocalOrderOptions, RegExp][])(
    `rejects %#: %o`,
    (structure, options, message) => {
      expect(() => compute_local_order(structure, options)).toThrow(message)
    },
  )

  test(`a molecule without a cell works with an explicit cutoff`, () => {
    expect(compute_local_order(molecule, { cutoff: FCC_CUTOFF }).solid).toHaveLength(32)
  })
})
