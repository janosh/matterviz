// Centrosymmetry against an in-test brute force of its definition, CNA invariance under rigid
// motions, and one OVITO 3.15.5 smoke case: a molten fcc snapshot whose adaptive CNA types
// OVITO's CommonNeighborAnalysisModifier wrote alongside the coordinates.
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import type { Crystal } from '#lib/structure/index.ts'
import { compute_structure_id } from '#lib/structure-id/compute-structure-id.ts'
import { make_site } from '#lib/structure/site.ts'
import { describe, expect, test } from 'vite-plus/test'
import { load_json } from '../test-fixtures.ts'
import { make_fcc, with_random_displacements } from './lattices.ts'

const { ovito_version, fcc_molten } = load_json<{
  ovito_version: string
  fcc_molten: { matrix: Matrix3x3; positions: Vec3[]; cna_adaptive: number[] }
}>(`${import.meta.dirname}/ovito_reference.json.gz`)

const to_crystal = (matrix: Matrix3x3, positions: Vec3[]): Crystal => ({
  sites: positions.map((xyz) =>
    make_site(`Cu`, math.create_cart_to_frac(matrix)(xyz), xyz, `Cu`),
  ),
  lattice: { matrix, pbc: [true, true, true], ...math.compute_lattice_params(matrix) },
})
const cna_types_of = (crystal: Crystal): number[] => {
  const { cna_types } = compute_structure_id(crystal, { skip_csp: true })
  if (!cna_types) throw new Error(`CNA was not computed`)
  return Array.from(cna_types)
}

test(`fcc_molten: adaptive CNA matches OVITO ${ovito_version} atom for atom`, () => {
  const { matrix, positions, cna_adaptive } = fcc_molten
  expect(cna_types_of(to_crystal(matrix, positions))).toEqual(cna_adaptive)
})

// The LAMMPS/OVITO convention of compute-csp.ts: the 12 nearest neighbors, all 66 values
// |r_i + r_j|² and the sum of the smallest 6, here over every periodic image within ±1 cell
describe(`centrosymmetry matches a brute force of its definition`, () => {
  const brute_csp = (crystal: Crystal): number[] => {
    const { matrix } = crystal.lattice
    const shifts = [-1, 0, 1].flatMap((n_a) =>
      [-1, 0, 1].flatMap((n_b) =>
        [-1, 0, 1].map((n_c) =>
          math.add(...[n_a, n_b, n_c].map((n_cell, axis) => math.scale(matrix[axis], n_cell))),
        ),
      ),
    )
    return crystal.sites.map(({ xyz: center }) => {
      const bonds = crystal.sites
        .flatMap(({ xyz }) =>
          shifts.map((shift) => math.subtract(math.add(xyz, shift), center)),
        )
        .filter((bond) => Math.hypot(...bond) > 1e-9)
        .toSorted((bond_1, bond_2) => Math.hypot(...bond_1) - Math.hypot(...bond_2))
        .slice(0, 12)
      const pair_sums = bonds.flatMap((bond_i, idx) =>
        bonds.slice(idx + 1).map((bond_j) => Math.hypot(...math.add(bond_i, bond_j)) ** 2),
      )
      expect(pair_sums).toHaveLength(66)
      return pair_sums
        .toSorted((val_1, val_2) => val_1 - val_2)
        .slice(0, 6)
        .reduce((sum, val) => sum + val, 0)
    })
  }

  // 0.05 Å keeps every site near fcc (CSP ~0.1 Å²), 0.4 Å is liquid-like (CSP ~5 Å²). Both
  // sides sum the same six f64 terms, in different order: measured gaps 2.2e-15 and 1.4e-14 Å²
  test.each([
    [0.05, 3],
    [0.4, 11],
  ])(`fcc with %f Å random displacements (seed %i) to 1e-12 Å²`, (amplitude, seed) => {
    const crystal = with_random_displacements(make_fcc([3, 3, 3]), amplitude, seed)
    const { centrosymmetry } = compute_structure_id(crystal, {
      skip_cna: true,
      n_csp_neighbors: 12,
    })
    if (!centrosymmetry) throw new Error(`CSP was not computed`)
    const expected = brute_csp(crystal)
    expect(Math.min(...expected)).toBeGreaterThan(1e-3) // no site is accidentally perfect
    for (const [idx, value] of expected.entries()) {
      expect(Math.abs(centrosymmetry[idx] - value), `site ${idx}`).toBeLessThan(1e-12)
    }
  })
})

// CNA reads only interatomic distances, so rotating the whole crystal (cell and atoms) and
// translating every atom by a non-lattice vector must leave each atom's type unchanged. The
// molten snapshot mixes fcc and other atoms, so a broken neighbor search shows up as flips.
test(`adaptive CNA is invariant under rotation and translation`, () => {
  const { matrix, positions, cna_adaptive } = fcc_molten
  const [angle_1, angle_2] = [0.7, 1.9]
  const rot_z: Matrix3x3 = [
    [Math.cos(angle_1), -Math.sin(angle_1), 0],
    [Math.sin(angle_1), Math.cos(angle_1), 0],
    [0, 0, 1],
  ]
  const rot_x: Matrix3x3 = [
    [1, 0, 0],
    [0, Math.cos(angle_2), -Math.sin(angle_2)],
    [0, Math.sin(angle_2), Math.cos(angle_2)],
  ]
  const rotation = math.dot(rot_x, rot_z)
  const rotate = (vec: Vec3) => math.mul_3x3_vec3(rotation, vec)
  const translation: Vec3 = [23.1, -31.4, 42.9]
  const moved = to_crystal(
    matrix.map(rotate) as Matrix3x3,
    positions.map((xyz) => math.add(rotate(xyz), translation)),
  )
  expect(cna_types_of(moved)).toEqual(cna_adaptive)
  expect(new Set(cna_adaptive).size).toBeGreaterThan(1)
})
