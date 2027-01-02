import { create_frac_to_cart, type Matrix3x3, type Vec3 } from '#lib/math.ts'
import {
  cell_to_fractional,
  cutaway_contains,
  DEFAULT_CUTAWAY,
  resolve_cutaway,
} from '#lib/structure/cutaway.ts'
import { Matrix4, Vector3 } from 'three/webgpu'
import { describe, expect, test } from 'vite-plus/test'

// Triclinic cell rows (lattice vectors a, b, c)
const cell: Matrix3x3 = [
  [4, 0, 0],
  [1, 5, 0],
  [0.5, 0.5, 6],
]
const fractional = (matrix: Matrix4, point: Vec3) =>
  new Vector3(...point).applyMatrix4(matrix).toArray()

test(`cell_to_fractional maps each lattice vector, offset by the origin, to its unit axis`, () => {
  const origin: Vec3 = [1, -2, 0.5]
  const matrix = cell_to_fractional(cell, origin)
  for (const [axis, vector] of cell.entries()) {
    const unit = [0, 0, 0]
    unit[axis] = 1
    const point = vector.map((val, idx) => val + origin[idx]) as Vec3
    for (const [idx, val] of fractional(matrix, point).entries()) {
      expect(val).toBeCloseTo(unit[idx], 12)
    }
  }
  for (const val of fractional(matrix, origin)) expect(val).toBeCloseTo(0, 12)
})

// Going through Cartesian coordinates leaves the atoms of a layer 1e-16 to either side of it
test.each([
  [`plane`, 0.6, 0.6],
  [`slab`, 0.5, 0.4],
] as const)(`a %s keeps every atom of a layer on its bound`, (mode, position, layer) => {
  const to_cart = create_frac_to_cart(cell)
  for (const axis of [0, 1, 2] as const) {
    const cutaway = resolve_cutaway({ mode, axis, position, thickness: 0.2 }, cell)
    const n_kept = (coord: number) => {
      const atoms = Array.from({ length: 64 }, (_, idx): Vec3 => {
        const abc: Vec3 = [Math.floor(idx / 8) / 8, (idx % 8) / 8, (idx % 8) / 8]
        abc[axis] = coord
        return to_cart(abc)
      })
      return atoms.filter((xyz) => cutaway_contains(cutaway, xyz)).length
    }
    expect(n_kept(layer)).toBe(64)
    expect(n_kept(mode === `plane` ? layer + 1e-4 : layer - 1e-4)).toBe(0)
  }
})

describe(`resolve_cutaway`, () => {
  const slab = { mode: `slab` as const, axis: 2 as const, position: 0.5, thickness: 0.2 }

  test(`a supplied transform passes through`, () => {
    const transform = new Matrix4().makeScale(2, 2, 2)
    expect(
      resolve_cutaway({ ...slab, cartesian_to_fractional: transform }, cell),
    ).toStrictEqual({ ...slab, cartesian_to_fractional: transform })
  })

  // Movie configs pass plain JSON settings: they slice the displayed structure's own cell
  test(`JSON settings without a transform slice the structure's cell`, () => {
    const resolved = resolve_cutaway({ ...slab, whole_atoms: true }, cell)
    expect(resolved).toMatchObject({ ...slab, whole_atoms: true })
    if (!resolved) throw new Error(`no cutaway resolved`)
    expect(resolved.cartesian_to_fractional.elements).toStrictEqual(
      cell_to_fractional(cell).elements,
    )
  })

  test(`settings left out take their defaults`, () => {
    expect(resolve_cutaway({ mode: `plane` }, cell)).toStrictEqual({
      ...DEFAULT_CUTAWAY,
      mode: `plane`,
      cartesian_to_fractional: cell_to_fractional(cell),
    })
  })

  // oxfmt-ignore
  test.each([
    [`no cutaway`, undefined, cell, undefined],
    [`an inactive one without a cell`, { ...slab, mode: `off` as const }, undefined, undefined],
  ])(`%s resolves to nothing`, (_name, cutaway, lattice_cell, expected) => {
    expect(resolve_cutaway(cutaway, lattice_cell)).toStrictEqual(expected)
  })

  test(`an active one without a transform or cell fails fast`, () => {
    expect(() => resolve_cutaway(slab, undefined)).toThrow(
      `A slab cutaway needs cartesian_to_fractional or a structure with a lattice`,
    )
  })
})
