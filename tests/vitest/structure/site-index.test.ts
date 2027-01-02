import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import { create_frac_to_cart } from '#lib/math.ts'
import { create_site_index } from '#lib/structure/site-index.ts'
import { describe, expect, test } from 'vite-plus/test'
import { make_rng } from '../numeric-helpers.ts'

describe(`create_site_index`, () => {
  // oxfmt-ignore
  test.each<[string, number, Matrix3x3, number]>([
    [`cubic`, 60, [[8, 0, 0], [0, 8, 0], [0, 0, 8]], 1],
    [`skewed`, 60, [[7, 0, 0], [-3, 6, 0], [1, 2, 9]], 1.5],
    [`flat, with one or two buckets per axis`, 4, [[9, 0, 0], [0, 2.5, 0], [0, 0, 1.2]], 1],
  ])(`%s cell: finds the sites a full scan finds`, (_name, n_sites, matrix, tolerance) => {
    const random = make_rng(7)
    const random_abc = (): Vec3 => [random(), random(), random()].map((val) => 4 * val - 2) as Vec3
    const sites = Array.from({ length: n_sites }, random_abc) // in several cells
    const index = create_site_index(matrix, tolerance, sites.length)
    for (const [idx, abc] of sites.entries()) index.add(abc, idx)
    const to_cart = create_frac_to_cart(matrix)
    const n_found = { some: 0, none: 0 }
    for (let query_idx = 0; query_idx < 200; query_idx++) {
      const query = random_abc()
      const near = sites
        .map((abc, idx) => {
          const delta = abc.map((val, axis) => val - query[axis])
          const image = delta.map((val) => val - Math.round(val)) as Vec3
          return { idx, distance: Math.hypot(...to_cart(image)) }
        })
        .filter(({ distance }) => distance <= tolerance)
        .toSorted((site_1, site_2) => site_1.distance - site_2.distance)
      n_found[near.length ? `some` : `none`]++
      expect(index.nearest(query)).toBe(near[0]?.idx)
      const seen: number[] = []
      expect(index.site_at(query, (idx) => seen.push(idx) < 0)).toBeUndefined()
      expect([...new Set(seen)].toSorted((idx_1, idx_2) => idx_1 - idx_2)).toStrictEqual(
        near.map(({ idx }) => idx).toSorted((idx_1, idx_2) => idx_1 - idx_2),
      )
    }
    expect(Math.min(n_found.some, n_found.none)).toBeGreaterThan(10)
  })

  test(`ties go to the lowest index, non-finite positions are near nothing`, () => {
    const index = create_site_index([[5, 0, 0], [0, 5, 0], [0, 0, 5]], 0.5, 4) // oxfmt-ignore
    index.add([Number.NaN, 0, 0], 0)
    index.add([0.0625, 0, 0], 2)
    index.add([0.9375, 0, 0], 1)
    expect(index.nearest([0, 0, 0])).toBe(1)
    expect(index.site_at([0, 0, 0], (idx) => idx === 2)).toBe(2)
    expect(index.site_at([0, 0, 0], (idx) => idx === 0)).toBeUndefined()
    expect(index.nearest([Number.NaN, 0, 0])).toBeUndefined()
  })
})
