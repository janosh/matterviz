import type { AnyStructure } from '#lib'
import { type Vec3, cross_3d, dot, scale, subtract } from '#lib/math.ts'
import type { BondPair } from '#lib/structure/index.ts'
import {
  electroneg_ratio,
  explicit_only,
  is_spectator_center,
  structure_bond_to_bond_pair,
} from '#lib/structure/bonding.ts'
import { get_pbc_image_sites } from '#lib/structure/pbc.ts'
import { DEFAULTS } from '#lib/settings.ts'
import {
  build_adjacency,
  compute_polyhedra,
  cache_prepared_polyhedra,
  convex_hull_3d,
  polyhedra_options_from,
} from '#lib/structure/polyhedra.ts'
import {
  create_fat_segments,
  merge_polyhedra_buffers,
  update_fat_segments,
  update_polyhedra_faces,
} from '#lib/structure/polyhedra-render.ts'
import type { Polyhedron } from '#lib/structure/polyhedra.ts'
import { make_supercell } from '#lib/structure/supercell.ts'
import { BondFrame, pack_bonds } from '#lib/structure/bond-rendering.ts'
import { create_numeric_md_frame, FrameView } from '#lib/trajectory/frame.ts'
import { make_site, numeric_sites } from '#lib/structure/site.ts'
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  InterleavedBufferAttribute,
  Vector3,
} from 'three/webgpu'
import { describe, expect, test, vi } from 'vite-plus/test'
import {
  fcc_primitive_matrix,
  image_options,
  make_crystal,
  make_rocksalt,
  make_srtio3,
  SRTIO3_A,
} from '../test-fixtures.ts'
import { octahedron_points } from './geometry-fixtures.ts'

const custom_red = { mode: `custom`, color: `#ff0000` } as const
// Deterministic pseudo-random numbers in [0, 1] (LCG, glibc parameters)
const lcg = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}
// per-test spies: a trailing `warn.mockRestore()` is skipped by the first failing assertion
test.each([`#222222`, `#ff8800`])(
  `pronounced polyhedra outlines in %s with faint faces`,
  (color) => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0])
    const rgb = new Color(color).toArray()
    const colors = new Float32Array([...rgb, 1, 0, 0, 1, 0, 0, ...rgb])
    const edges = create_fat_segments(positions, colors)
    try {
      expect(DEFAULTS.structure.polyhedra_opacity).toBe(0.15)
      expect(edges.material.linewidth).toBe(1)
      expect(edges.material.worldUnits).toBe(false)
      expect(edges.material.opacity).toBe(1)
      expect(edges.material.transparent).toBe(false)
      expect(edges.material.vertexColors).toBe(true)
      expect(edges.material.color.getHexString()).toBe(`ffffff`)
      expect(edges.geometry.instanceCount).toBe(2)
      for (const [prefix, expected] of [
        [`instance`, positions],
        [`instanceColor`, colors],
      ] as const) {
        const endpoints = [0, 1].flatMap((idx) =>
          [`Start`, `End`].flatMap((suffix) =>
            new Vector3()
              .fromBufferAttribute(edges.geometry.getAttribute(`${prefix}${suffix}`), idx)
              .toArray(),
          ),
        )
        expect(endpoints).toStrictEqual(Array.from(expected))
      }
      const material = edges.material
      let geometry = edges.geometry
      let retired = vi.spyOn(geometry, `dispose`)
      // Growth, shrink, empty and regrowth keep the material and reuse allocated buffers.
      for (const count of [3, 2, 0, 3]) {
        const moved = new Float32Array(count * 6).fill(count + 0.5)
        const recolored = new Float32Array(count * 6).fill(0.25)
        update_fat_segments(edges, moved, recolored)
        // bounds cover the drawn edges only, never stale capacity from the larger frame before
        const { boundingBox: box, boundingSphere: sphere } = edges.geometry
        const bounds = count ? [count + 0.5, count + 0.5, 0] : [Infinity, -Infinity, -1] // empty
        expect([box?.min.x, box?.max.x, sphere?.radius]).toStrictEqual(bounds)
        expect(edges.material).toBe(material)
        expect(edges.geometry.instanceCount).toBe(count)
        if (count > geometry.getAttribute(`instanceStart`).count) {
          expect(retired).toHaveBeenCalledOnce()
          geometry = edges.geometry
          retired = vi.spyOn(geometry, `dispose`)
        } else expect(edges.geometry).toBe(geometry)
        for (const [name, expected] of [
          [`instanceStart`, moved],
          [`instanceColorStart`, recolored],
        ] as const) {
          const attribute = edges.geometry.getAttribute(name)
          if (!(attribute instanceof InterleavedBufferAttribute))
            throw new TypeError(`Expected interleaved outline buffer`)
          expect(attribute.data.array.slice(0, count * 6)).toStrictEqual(expected)
          expect(attribute.data.updateRanges).toStrictEqual([{ start: 0, count: count * 6 }])
        }
        expect(retired).not.toHaveBeenCalled()
      }
    } finally {
      edges.geometry.dispose()
      edges.material.dispose()
    }
  },
)

// Minimal BondPair stub (only fields polyhedra code reads)
const make_bond = (site_idx_1: number, site_idx_2: number): BondPair => ({
  pos_1: [0, 0, 0],
  pos_2: [0, 0, 0],
  site_idx_1,
  site_idx_2,
  bond_length: 1,
})
// Site indices 1..count, the neighbors of a center at site 0
const sites_after_0 = (count: number): number[] =>
  Array.from({ length: count }, (_, idx) => idx + 1)
// Bonds from a center site to each listed neighbor site
const bonds_from = (center: number, neighbor_idxs: number[]): BondPair[] =>
  neighbor_idxs.map((idx) => make_bond(center, idx))

// Real-geometry bond from site 0 to `site_idx`, optionally to a periodic image of it.
// Unlike make_bond above, positions and length come from the structure.
const image_bond = (structure: AnyStructure, site_idx: number, cell_shift?: Vec3): BondPair =>
  structure_bond_to_bond_pair(structure, {
    site_idx_1: 0,
    site_idx_2: site_idx,
    order: 1,
    ...(cell_shift && { cell_shift }),
  })

const add_vec = (origin: Vec3, off: readonly number[]): Vec3 =>
  origin.map((coord, axis) => coord + off[axis]) as Vec3
// Normal of triangle (a, b, c) - not normalized (only signs/ratios are used)
const tri_normal = ([vert_a, vert_b, vert_c]: Vec3[]): Vec3 =>
  cross_3d(subtract(vert_b, vert_a), subtract(vert_c, vert_a))
const face_verts = (hull: { vertices: Vec3[] }, face: number[]): Vec3[] =>
  face.map((idx) => hull.vertices[idx])
const sorted_vertex_sites = (poly: Polyhedron): number[] =>
  poly.vertex_site_idxs.toSorted((left, right) => left - right)
// 1.8 Å bonds that close exactly one regular (8-face) octahedron around site 0
const expect_one_octahedron = (structure: AnyStructure, bonds: BondPair[]): Polyhedron => {
  for (const bond of bonds) expect(bond.bond_length).toBeCloseTo(1.8, 12)
  const [poly, ...rest] = compute_polyhedra(structure, bonds)
  expect(rest).toHaveLength(0)
  expect(poly.vertices).toHaveLength(6)
  expect(poly.faces).toHaveLength(8)
  expect(poly.volume).toBeCloseTo((4 / 3) * 1.8 ** 3, 12)
  return poly
}
// vertex_site_idxs maps each hull vertex to the site at that exact position
const expect_vertices_on_sites = (poly: Polyhedron, structure: AnyStructure) => {
  for (const [vertex_idx, site_idx] of poly.vertex_site_idxs.entries())
    expect(poly.vertices[vertex_idx]).toStrictEqual(structure.sites[site_idx].xyz)
}

const cube_points = (side: number): Vec3[] =>
  [0, 1].flatMap((coord_x) =>
    [0, 1].flatMap((coord_y) =>
      [0, 1].map((coord_z): Vec3 => [coord_x * side, coord_y * side, coord_z * side]),
    ),
  )

// `center` site at `origin` surrounded by an octahedron of `vertex` sites at `dist`
const octahedron_sites = (center: string, vertex: string, origin: Vec3, dist: number) => [
  { element: center, xyz: origin },
  ...octahedron_points.map((off) => ({
    element: vertex,
    xyz: add_vec(origin, scale(off, dist)),
  })),
]
// `center` at `origin` with 4 `vertex` sites at tetrahedral positions `dist` away
const tetrahedron_sites = (center: string, vertex: string, origin: Vec3, dist: number) => {
  const off = dist / Math.sqrt(3)
  // oxfmt-ignore
  const offsets = [[off, off, off], [-off, -off, off], [-off, off, -off], [off, -off, -off]]
  const vertices = offsets.map((offset) => ({ element: vertex, xyz: add_vec(origin, offset) }))
  return [{ element: center, xyz: origin }, ...vertices]
}

describe(`convex_hull_3d`, () => {
  // oxfmt-ignore
  const tetra: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]
  // oxfmt-ignore
  test.each([
    [`tetrahedron`, tetra, 4, 4, 1 / 6, 10],
    [`octahedron`, octahedron_points, 8, 6, 4 / 3, 10],
    [`cube (side 2.5)`, cube_points(2.5), 12, 8, 2.5 ** 3, 8],
    // interior points must not survive as hull vertices
    [`octahedron + interior points`, [...octahedron_points, [0, 0, 0], [0.1, 0.1, 0.1]], 8, 6, 4 / 3, 10],
    // a point within eps of another is deduped
    [`tetrahedron + near-duplicate point`, [...tetra, [1e-9, 0, 0]], 4, 4, 1 / 6, 8],
  ] as const)(
    `%s hulls to %i faces / %i vertices`,
    (_name, points, faces, vertices, volume, precision) => {
      const hull = convex_hull_3d(points as [number, number, number][])
      expect(hull.faces).toHaveLength(faces)
      expect(hull.vertices).toHaveLength(vertices)
      expect(hull.volume).toBeCloseTo(volume, precision)
    },
  )

  // oxfmt-ignore
  test.each([
    [`fewer than 4 points`, [[0, 0, 0], [1, 0, 0], [0, 1, 0]]],
    [`coplanar square`, [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]],
    [`collinear points`, [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]]],
    [`duplicate points only`, [[1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1]]],
  ] as [string, Vec3[]][])(`degenerate input: %s -> no faces, zero volume`, (_label, points) => {
    const hull = convex_hull_3d(points)
    expect(hull.faces).toHaveLength(0)
    expect(hull.volume).toBe(0)
  })

  // Split partial sites a rounding apart (here 1e-4 Å) double a corner: the sliver faces between
  // the copies broke the horizon, giving hulls of 13.3 A^3 for a 10.7 A^3 octahedron
  test(`near-duplicate corners keep the octahedron's volume`, () => {
    const rand = lcg(7)
    const corners = octahedron_points.map((point) => point.map((coord) => 2 * coord) as Vec3)
    for (let trial = 0; trial < 200; trial++) {
      const jitter = (point: Vec3) =>
        point.map((coord) => coord + 1e-4 * (rand() - 0.5)) as Vec3
      const points = [...corners.map(jitter), ...corners.slice(0, 3).map(jitter)]
      const hull = convex_hull_3d(points)
      expect(hull.volume).toBeCloseTo(32 / 3, 2)
      expect(hull.faces).toHaveLength(8)
    }
  })

  // MgB2's Mg: coordinates rounded to a CIF's 6 decimals bend the hexagons by more than the hull's
  // tolerance. 652 of 1500 such prisms came out self-overlapping, up to 1.9x too large.
  test(`rounded hexagonal prisms keep their volume in any orientation`, () => {
    const rand = lcg(3)
    const prism = [0, 1, 2, 3, 4, 5].flatMap((corner) =>
      [-1.76, 1.76].map((height): Vec3 => {
        const angle = (corner * Math.PI) / 3
        return [1.78 * Math.cos(angle), 1.78 * Math.sin(angle), height]
      }),
    )
    for (let trial = 0; trial < 200; trial++) {
      const rotation = new Euler(6.28 * rand(), 6.28 * rand(), 6.28 * rand())
      const points = prism.map((point) =>
        new Vector3(...point)
          .applyEuler(rotation)
          .toArray()
          .map((coord) => Number(coord.toFixed(6))),
      ) as Vec3[]
      const hull = convex_hull_3d(points)
      expect(hull.volume).toBeCloseTo(1.5 * Math.sqrt(3) * 1.78 ** 2 * 3.52, 3)
      expect(hull.faces).toHaveLength(20)
    }
  })

  test(`random point clouds satisfy Euler formula and outward normals`, () => {
    const rand = lcg(42)
    for (let trial = 0; trial < 20; trial++) {
      const points = Array.from(
        { length: 4 + Math.floor(rand() * 12) },
        () => [rand() * 10 - 5, rand() * 10 - 5, rand() * 10 - 5] as Vec3,
      )
      const hull = convex_hull_3d(points)
      if (hull.faces.length === 0) continue // degenerate by chance (unlikely)

      // Euler: V - E + F = 2 (triangulated closed surface: E = 3F/2)
      const edges = new Set(
        hull.faces.flatMap((face) =>
          face.map((from, idx) => {
            const target = face[(idx + 1) % 3]
            return from < target ? `${from}-${target}` : `${target}-${from}`
          }),
        ),
      )
      expect(hull.vertices.length - edges.size + hull.faces.length).toBe(2)
      expect(edges.size).toBe((3 * hull.faces.length) / 2)

      const centroid = hull.vertices
        .reduce<Vec3>((acc, vertex) => add_vec(acc, vertex), [0, 0, 0])
        .map((coord) => coord / hull.vertices.length) as Vec3
      for (const face of hull.faces) {
        const verts = face_verts(hull, face)
        const normal = tri_normal(verts)
        // face normal points away from the centroid
        expect(dot(normal, subtract(verts[0], centroid))).toBeGreaterThan(0)
        // every input point is inside or on the hull (within eps of each face plane)
        const norm_len = Math.hypot(...normal)
        for (const point of points) {
          expect(dot(normal, subtract(point, verts[0])) / norm_len).toBeLessThan(1e-6)
        }
      }
    }
  })
})

// Neighbor site indices of `center`, sorted (adjacency order is bond order)
const neighbor_idxs = (adjacency: ReturnType<typeof build_adjacency>, center: number) =>
  (adjacency.get(center) ?? [])
    .map((neighbor) => neighbor.site_idx)
    .toSorted((idx_a, idx_b) => idx_a - idx_b)

describe(`build_adjacency`, () => {
  test(`symmetric adjacency from bond pairs, minus self-bonds and repeats`, () => {
    const adjacency = build_adjacency([
      make_bond(0, 1),
      make_bond(1, 2),
      make_bond(0, 2),
      make_bond(0, 0),
      make_bond(1, 0),
    ])
    expect(neighbor_idxs(adjacency, 0)).toStrictEqual([1, 2])
    expect(neighbor_idxs(adjacency, 1)).toStrictEqual([0, 2])
    expect(neighbor_idxs(adjacency, 2)).toStrictEqual([0, 1])
    // proximity-perceived bonds carry no cell_shift, so vertices stay at site positions
    expect(adjacency.get(0)?.every((nbr) => nbr.offset === null)).toBe(true)
  })

  test(`same site through different cell shifts counts as separate neighbors`, () => {
    const structure = make_crystal(3.6, [
      { element: `Ti`, abc: [0, 0, 0] },
      { element: `O`, abc: [0.5, 0, 0] },
    ])
    const adjacency = build_adjacency([
      image_bond(structure, 1),
      image_bond(structure, 1, [-1, 0, 0]),
    ])
    expect(neighbor_idxs(adjacency, 0)).toStrictEqual([1, 1])
    // Ti (at x=0) sees the in-cell O at +1.8 Å (no offset) and its image at -1.8 Å
    expect(adjacency.get(0)?.map((nbr) => nbr.offset)).toStrictEqual([null, [-1.8, 0, 0]])
    // reverse direction negates the displacement, so O (at x=1.8) sees a Ti at +3.6 Å
    expect(adjacency.get(1)?.map((nbr) => nbr.offset)).toStrictEqual([null, [1.8, 0, 0]])
  })
})

// Na octahedrally coordinated by 6 Cl (rocksalt-like local environment)
const make_nacl_cluster = () => make_crystal(10, octahedron_sites(`Na`, `Cl`, [5, 5, 5], 2))
const octahedral_bonds = bonds_from(0, sites_after_0(6))

describe(`compute_polyhedra`, () => {
  test.each([false, true])(`bonded primitive-cell shell with packed bonds %s`, (packed) => {
    const structure = make_crystal(2, [{ element: `Cu`, abc: [0, 0, 0] }])
    // oxfmt-ignore
    const shifts: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    const records = shifts.map((cell_shift) => image_bond(structure, 0, cell_shift))
    const bonds = packed ? new BondFrame(structure, pack_bonds(records)) : records
    expect(compute_polyhedra(structure, bonds)).toStrictEqual([])
    const [poly, ...rest] = compute_polyhedra(structure, bonds, { neighbor_mode: `bonded` })
    expect(rest).toHaveLength(0)
    expect(poly.vertex_site_idxs).toStrictEqual([0, 0, 0, 0, 0, 0])
    expect(poly.faces).toHaveLength(8)
    expect(poly.volume).toBeCloseTo((4 / 3) * 2 ** 3, 12)
    for (const corner of octahedron_points)
      expect(poly.vertices).toContainEqual(corner.map((coordinate) => coordinate * 2))
  })

  test(`NaCl cluster: Na center forms octahedron, Cl does not`, () => {
    const structure = make_nacl_cluster()
    const [poly, ...rest] = compute_polyhedra(structure, octahedral_bonds)
    expect(rest).toHaveLength(0)
    expect(poly).toMatchObject({ center_element: `Na`, center_site_idx: 0 })
    expect(poly.faces).toHaveLength(8)
    expect(poly.volume).toBeCloseTo((4 / 3) * 2 ** 3, 6)
    expect(sorted_vertex_sites(poly)).toStrictEqual(sites_after_0(6))
    expect_vertices_on_sites(poly, structure)
  })

  // C is more electronegative than H, so methane gets no polyhedron
  test.each([
    [`Si`, `O`, 1.6, `anion`, [`Si`]],
    [`C`, `H`, 1.09, `anion`, []],
    [`C`, `H`, 1.09, `bonded`, [`C`]],
    [`Si`, `Si`, 2.35, `anion`, []],
    [`Si`, `Si`, 2.35, `bonded`, [`Si`]],
    [`Ge`, `Si`, 2.35, `bonded`, [`Ge`]],
  ] as const)(
    `%s%s4 at %s A in %s mode yields centers %j`,
    (center, vertex, dist, neighbor_mode, expected) => {
      const structure = make_crystal(10, tetrahedron_sites(center, vertex, [5, 5, 5], dist))
      const bonds = new BondFrame(structure, pack_bonds(bonds_from(0, [1, 2, 3, 4])))
      const prepared = compute_polyhedra(structure, bonds)
      cache_prepared_polyhedra(bonds, {}, prepared)
      const polyhedra = compute_polyhedra(structure, bonds, { neighbor_mode })
      expect(polyhedra.map((poly) => poly.center_element)).toStrictEqual(expected)
      for (const poly of polyhedra) {
        expect(poly.faces).toHaveLength(4)
        expect(sorted_vertex_sites(poly)).toStrictEqual(sites_after_0(4))
        expect_vertices_on_sites(poly, structure)
      }
    },
  )

  test.each([
    [{ min_neighbors: 7 }, 0],
    [{ min_neighbors: 6 }, 1],
    [{ max_neighbors: 5 }, 0],
    [{ max_neighbors: 5, included_center_elements: [`Na`] }, 1],
    [{ excluded_center_elements: [`Na`] }, 0],
    // Na (0.93) vs Cl (3.16): margin of 3 exceeds the EN gap, so Na no longer qualifies
    [{ electronegativity_margin: 3 }, 0],
    [{ neighbor_mode: `bonded` }, 1],
    [{ neighbor_mode: `bonded`, excluded_center_elements: [`Na`] }, 0],
  ] satisfies [Parameters<typeof compute_polyhedra>[2], number][])(
    `NaCl center filters %j leave %i polyhedra`,
    (options, expected) => {
      const structure = make_nacl_cluster()
      const bonds = new BondFrame(structure, pack_bonds(octahedral_bonds))
      const prepared = compute_polyhedra(structure, bonds)
      cache_prepared_polyhedra(bonds, {}, prepared)
      expect(compute_polyhedra(structure, bonds)).toBe(prepared)
      expect(compute_polyhedra(structure, bonds, options)).toHaveLength(expected)
    },
  )

  test(`boundary completeness: truncated supercell copies are skipped`, () => {
    // Rocksalt NaCl conventional cell -> real bonding -> 3x3x3 supercell without
    // image atoms: interior Na atoms keep CN 6, boundary copies are truncated
    const supercell = make_supercell(make_rocksalt(), [3, 3, 3])
    const bonds = electroneg_ratio(supercell)
    const polyhedra = compute_polyhedra(supercell, bonds)

    expect(polyhedra.length).toBeGreaterThan(0)
    // Every rendered polyhedron must be a full octahedron (CN 6), never truncated
    for (const poly of polyhedra) {
      expect(poly.center_element).toBe(`Na`)
      expect(poly.vertex_site_idxs).toHaveLength(6)
      expect(poly.faces).toHaveLength(8)
    }
    // Truncation check: boundary Na sites exist but don't render
    const adjacency = build_adjacency(bonds)
    const is_truncated_na = (idx: number) =>
      supercell.sites[idx].species[0].element === `Na` && (adjacency.get(idx)?.length ?? 0) < 6
    expect(supercell.sites.some((_site, idx) => is_truncated_na(idx))).toBe(true)
    const rendered = new Set(polyhedra.map((poly) => poly.center_site_idx))
    for (const idx of supercell.sites.keys()) {
      if (is_truncated_na(idx)) expect(rendered.has(idx)).toBe(false)
    }
  })

  test(`single unit cell with PBC images: base Na get full octahedra with real-atom corners`, () => {
    // Bond-completing image atoms (find_image_atoms phase 2) provide every
    // boundary neighbor as a real displayed atom, so all base Na render complete
    // octahedra and every polyhedron corner coincides with a displayed site.
    const with_images = get_pbc_image_sites(make_rocksalt(), image_options())
    const polyhedra = compute_polyhedra(with_images, electroneg_ratio(with_images))

    // all 4 base Na sites render complete octahedra
    const base_na_polyhedra = polyhedra.filter((poly) => poly.center_orig_idx < 4)
    expect(base_na_polyhedra.length).toBeGreaterThanOrEqual(4)
    for (const poly of base_na_polyhedra) {
      expect(poly.center_element).toBe(`Na`)
      expect(poly.vertex_site_idxs).toHaveLength(6)
      expect(poly.faces).toHaveLength(8)
    }
    // every polyhedron corner is a displayed atom (no phantom vertices)
    for (const poly of polyhedra) expect_vertices_on_sites(poly, with_images)
  })

  // A bonded anion inside the hull (7 bonds, 6 corners) must not make a completed copy look
  // truncated
  test(`a bonded vertex inside the hull keeps the stamped polyhedron drawn`, () => {
    // oxfmt-ignore
    const structure = make_crystal(10, [
      [`Ti`, [0.5, 0.5, 0.5]], [`O`, [0.68, 0.5, 0.5]], [`O`, [0.32, 0.5, 0.5]], [`O`, [0.5, 0.68, 0.5]],
      [`O`, [0.5, 0.32, 0.5]], [`O`, [0.5, 0.5, 0.68]], [`O`, [0.5, 0.5, 0.32]], [`O`, [0.53, 0.53, 0.53]],
    ])
    structure.properties = {
      bonds: sites_after_0(7).map((site_idx) => ({
        site_idx_1: 0,
        site_idx_2: site_idx,
        order: 1,
      })),
    }
    const options = { ...image_options(), bonding_strategy: `explicit_only` } as const
    const imaged = get_pbc_image_sites(structure, options)
    expect(imaged.sites[0].provenance?.polyhedron_center).toBe(true)
    const [poly, ...rest] = compute_polyhedra(imaged, explicit_only(imaged))
    expect([poly?.vertex_site_idxs.length, rest]).toStrictEqual([6, []])
  })

  // Corner-Ti SrTiO3: completion stamps all 8 displayed Ti copies whole. A removed corner bond
  // or a hidden corner O (whose bonds the scene drops) shrinks the octahedra it touched
  // instead of deleting them. Returns [base Ti CN, CN of every drawn polyhedron].
  const srtio3 = get_pbc_image_sites(make_srtio3(`corner`), image_options())
  // the bond from base Ti to the O at x = sign * a/2
  const is_ti_x_bond = (sign: number) => (bond: BondPair) =>
    [bond.site_idx_1, bond.site_idx_2].includes(0) &&
    [bond.pos_1, bond.pos_2].some(([x, y, z]) =>
      [x - (sign * SRTIO3_A) / 2, y, z].every((coord) => Math.abs(coord) < 1e-6),
    )
  test.each([
    [`no edit`, () => false, [6, Array(8).fill(6)]],
    [`+x corner bond removed`, is_ti_x_bond(1), [5, [5, ...Array(7).fill(6)]]],
    [`-x corner bond removed`, is_ti_x_bond(-1), [5, [5, ...Array(7).fill(6)]]],
    // site 2 is the base O at +x: the corner of base Ti and of its +x copy
    [
      `a corner hidden`,
      (bond: BondPair) => bond.site_idx_1 === 2 || bond.site_idx_2 === 2,
      [5, [5, 5, ...Array(6).fill(6)]],
    ],
  ] as const)(`stamped octahedra with %s`, (_label, dropped, [base_cn, cns]) => {
    const bonds = electroneg_ratio(srtio3).filter((bond) => !dropped(bond))
    const polyhedra = compute_polyhedra(srtio3, bonds)
    const base = polyhedra.find((poly) => poly.center_site_idx === 0)
    expect(base?.vertex_site_idxs.length).toBe(base_cn)
    const cn_list = polyhedra.map((poly) => poly.vertex_site_idxs.length)
    expect(cn_list.toSorted((left, right) => left - right)).toStrictEqual(cns)
  })

  // A center whose periodic polyhedron the cap rejects is stamped false on every copy, so its
  // truncated copies (CN below the cap) draw nothing, as the whole one draws nothing
  test(`capped centers draw no truncated copies`, () => {
    const options = { neighbor_mode: `bonded`, max_neighbors: 11 } as const
    const cu = make_crystal(fcc_primitive_matrix(3.61), [[`Cu`, [0, 0, 0]]])
    const imaged = get_pbc_image_sites(cu, image_options(`polyhedra`, options))
    expect(imaged.sites.map((site) => site.provenance?.polyhedron_center)).toStrictEqual(
      Array(8).fill(false),
    )
    const bonds = electroneg_ratio(imaged)
    expect(compute_polyhedra(imaged, bonds, options)).toStrictEqual([])
    // unstamped, the max-CN rule would draw the truncated copies
    const unstamped = {
      sites: imaged.sites.map(({ provenance, ...site }) => ({
        ...site,
        provenance: { ...provenance, polyhedron_center: undefined },
      })),
    }
    expect(compute_polyhedra(unstamped, bonds, options).length).toBeGreaterThan(0)
  })

  test(`explicit bonds with cell_shift close polyhedra across the cell boundary`, () => {
    // Ti near the x=0 face, octahedrally coordinated by 6 O at 1.8 Å. The 6th O sits in
    // the -x neighbor cell, reachable only through a bond cell_shift. Placing that vertex
    // at the in-cell O instead put it 4.2 Å away, which skewed the octahedron into a
    // lopsided hull of the wrong volume.
    // oxfmt-ignore
    const structure = make_crystal(6, [
      [`Ti`, [0.1, 0.5, 0.5]], [`O`, [0.4, 0.5, 0.5]], [`O`, [0.1, 0.8, 0.5]], [`O`, [0.1, 0.2, 0.5]],
      [`O`, [0.1, 0.5, 0.8]], [`O`, [0.1, 0.5, 0.2]], [`O`, [0.8, 0.5, 0.5]],
    ])
    const bonds = sites_after_0(6).map((site_idx) =>
      image_bond(structure, site_idx, site_idx === 6 ? [-1, 0, 0] : undefined),
    )
    const poly = expect_one_octahedron(structure, bonds)
    // the 6th corner sits at the -x image of site 6, not at its in-cell position
    expect(poly.vertices).toContainEqual([-1.2, 3, 3].map((val) => expect.closeTo(val, 12)))

    // Playback must produce the same periodic hull without expanding all atoms or bonds.
    const positions = new Float64Array(structure.sites.flatMap((site) => site.xyz))
    const numeric = new FrameView().update(
      create_numeric_md_frame(
        positions,
        new Uint8Array([22, 8, 8, 8, 8, 8, 8]),
        structure.lattice.matrix,
        undefined,
        0,
        {},
        [],
      ),
    ).structure
    const columns = numeric_sites.get(numeric)
    if (!columns) throw new Error(`Expected numeric sites`)
    const packed = new BondFrame(numeric, pack_bonds(bonds))
    vi.spyOn(columns, `materialize`).mockImplementation(() => {
      throw new Error(`Expanded all atoms`)
    })
    vi.spyOn(packed, `materialize`).mockImplementation(() => {
      throw new Error(`Expanded all bonds`)
    })
    expect(build_adjacency(packed)).toStrictEqual(build_adjacency(bonds))
    expect(compute_polyhedra(numeric, packed)).toStrictEqual([poly])
  })

  // Degeneracy is a fraction of the hull's own extent cubed, not an absolute A^3 volume, so it
  // measures flatness at any coordinate scale: a CN-6 ring puckered by 2 mA across 3.6 A is
  // 0.022 A^3 (20x the old absolute 1e-3) yet fills 4.8e-4 of its bounding cube.
  test.each([
    [0, 1, 0], // exactly coplanar (square-planar PtCl4 and friends)
    [0.002, 1, 0], // near-planar
    [0.005, 1, 1], // the same ring puckered 2.5x further
    [0.002, 0.01, 0], // both verdicts survive a 100x shrink
    [0.005, 0.01, 1],
  ])(`CN-6 ring puckered %s at scale %s -> %i polyhedra`, (pucker, size, n_polyhedra) => {
    const [radius, pucker_z] = [1.8 * size, pucker * size]
    const ring = Array.from({ length: 6 }, (_un, idx) => ({
      element: `O`,
      xyz: [
        radius * Math.cos((idx * Math.PI) / 3),
        radius * Math.sin((idx * Math.PI) / 3),
        idx % 2 ? pucker_z : -pucker_z,
      ] as Vec3,
    }))
    const structure = make_crystal(20, [{ element: `Ti`, xyz: [0, 0, 0] as Vec3 }, ...ring])
    const bonds = sites_after_0(6).map((site_idx) => image_bond(structure, site_idx))
    expect(compute_polyhedra(structure, bonds)).toHaveLength(n_polyhedra)
  })

  test(`one neighbor site bonded through two cell shifts counts twice`, () => {
    // Rocksalt-like: Ti at the origin has CN 6 via only 3 O sites, each bonded twice
    // (in-cell at +a/2 and through the -1 image at -a/2). Collapsing the two bonds onto
    // one neighbor left CN 3, below min_neighbors, so nothing rendered at all.
    // oxfmt-ignore
    const structure = make_crystal(3.6, [[`Ti`, [0, 0, 0]], [`O`, [0.5, 0, 0]], [`O`, [0, 0.5, 0]], [`O`, [0, 0, 0.5]]])
    // each O bonded twice: in-cell, then through the -1 image along its own axis
    const bonds = [1, 2, 3].flatMap((site_idx) => [
      image_bond(structure, site_idx),
      image_bond(
        structure,
        site_idx,
        [0, 1, 2].map((axis) => (axis === site_idx - 1 ? -1 : 0)) as Vec3,
      ),
    ])
    expect(expect_one_octahedron(structure, bonds).center_element).toBe(`Ti`)
  })

  test(`one physical neighbor reached twice is counted once`, () => {
    // The proximity search finds a boundary Na-Cl bond against an appended image atom;
    // a file's bond block can state the same bond as a cell_shift against the BASE Cl.
    // Both land on one position, so the hull dedupes the vertex - but counting it twice
    // inflated the CN that gates max_neighbors and the boundary-completeness check.
    const structure = get_pbc_image_sites(make_rocksalt(), image_options())
    const bonds = electroneg_ratio(structure)
    // site 0 is Na at the origin; site 4 is the Cl at +a/2 along x, restated as its -x image
    const dupe = image_bond(structure, 4, [-1, 0, 0])
    expect(dupe.bond_length).toBeCloseTo(2.82, 12) // same 2.82 Å bond, not a new neighbor

    // max_neighbors 6 exposes the intermediate count: an inflated 7 trips the cap and
    // the octahedron vanishes, so both bond lists must give the same CN-6 polyhedron
    const at_cap = (bond_list: BondPair[]) =>
      compute_polyhedra(structure, bond_list, { max_neighbors: 6 }).find(
        (poly) => poly.center_site_idx === 0,
      )
    expect(at_cap(bonds)?.vertices).toHaveLength(6)
    expect(at_cap([...bonds, dupe])?.vertices).toHaveLength(6)
    expect(at_cap([...bonds, dupe])?.volume).toBeCloseTo(at_cap(bonds)?.volume ?? 0, 12)
  })

  // A disordered anion stored as two split sites on one position (O 0.5 + F 0.5, the form
  // merge_split_partial_sites draws as one atom) is one vertex: counted per site, the TiX6
  // octahedron had CN 12, past max_neighbors, and vanished
  test(`split partial-occupancy vertices count once`, () => {
    const sites = [
      make_site(`Ti`, [0, 0, 0], [0, 0, 0], `Ti`),
      ...octahedron_points.flatMap((arm) =>
        [`O`, `F`].map((element) =>
          make_site(element as `O` | `F`, [0, 0, 0], scale(arm, 1.95), element, {}, 0.5),
        ),
      ),
    ]
    const structure = { sites }
    const shells = compute_polyhedra(structure, electroneg_ratio(structure)).map(
      ({ center_element, vertices }) => [center_element, vertices.length],
    )
    expect(shells).toStrictEqual([[`Ti`, 6]])
  })

  test(`duplicate center positions are deduped`, () => {
    // Two sites at the same position (base + fake image) must yield one polyhedron
    const structure = make_nacl_cluster()
    structure.sites.push({ ...structure.sites[0], provenance: { image_of: 0 } })
    const bonds = [...octahedral_bonds, ...bonds_from(7, sites_after_0(6))]
    expect(compute_polyhedra(structure, bonds)).toHaveLength(1)
  })

  test(`empty inputs return no polyhedra`, () => {
    expect(compute_polyhedra(make_nacl_cluster(), [])).toHaveLength(0)
    expect(compute_polyhedra({ sites: [] }, octahedral_bonds)).toHaveLength(0)
    const elemental = make_nacl_cluster()
    for (const site of elemental.sites) site.species = [{ element: `Si`, occu: 1 }]
    // A composition with no eligible anion pairs must skip the bond graph entirely.
    const bonds = [...octahedral_bonds]
    const read_bond = vi.fn(() => octahedral_bonds[0])
    Object.defineProperty(bonds, 0, { get: read_bond })
    expect(compute_polyhedra(elemental, bonds)).toStrictEqual([])
    expect(read_bond).not.toHaveBeenCalled()
  })

  test(`recomputes when same structure coordinates mutate`, () => {
    const structure = make_nacl_cluster()
    expect(compute_polyhedra(structure, octahedral_bonds)[0].volume).toBeCloseTo(
      (4 / 3) * 8,
      12,
    )

    // stretch the +x Cl to 4 Å: a square bipyramid with apices 4 and 2 above/below the base
    structure.sites[1].xyz = [9, 5, 5] as Vec3
    const [poly] = compute_polyhedra(structure, octahedral_bonds)
    expect(poly.volume).toBeCloseTo((1 / 3) * 8 * (4 + 2), 12)
    expect(poly.vertices).toContainEqual([9, 5, 5])
  })

  // Timing lives in perf-baselines.test.ts (its 2x band on the 8000-site detect also catches a
  // quadratic blow-up); a wall-clock ratio here failed under CPU contention from parallel workers
  test(`10x10x10 rocksalt supercell (8000 sites) detects and merges at scale`, () => {
    const supercell = make_supercell(make_rocksalt(), [10, 10, 10])
    const polyhedra = compute_polyhedra(supercell, electroneg_ratio(supercell))
    expect(polyhedra.length).toBeGreaterThan(500) // most interior Na render
    expect(merge_polyhedra_buffers(polyhedra, custom_red).triangle_count).toBeGreaterThan(0)
  })
})

describe(`VESTA-style detection rules`, () => {
  test(`every bonded anion is a vertex, even a long one (tetragonal BaTiO3 Ti-O)`, () => {
    // Ferroelectric BaTiO3 has Ti off-center in its octahedron: 5 O at 1.83-2.0 Å and the
    // 6th at 2.39 Å (1.31x the shortest). The bond detector keeps that bond, so the
    // polyhedron must close into an octahedron rather than a square pyramid - a 30%
    // distance trim used to drop the 6th vertex and halve the volume.
    const structure = make_crystal(12, [
      { element: `Ti`, xyz: [6, 6, 6] as Vec3 },
      { element: `O`, xyz: [6, 6, 4.17] as Vec3 }, // 1.83 Å
      { element: `O`, xyz: [8, 6, 6] as Vec3 }, // 2.0 Å
      { element: `O`, xyz: [4, 6, 6] as Vec3 },
      { element: `O`, xyz: [6, 8, 6] as Vec3 },
      { element: `O`, xyz: [6, 4, 6] as Vec3 },
      { element: `O`, xyz: [6, 6, 8.39] as Vec3 }, // 2.39 Å
    ])
    const [poly, ...rest] = compute_polyhedra(structure, octahedral_bonds)
    expect(rest).toHaveLength(0)
    expect(sorted_vertex_sites(poly)).toStrictEqual(sites_after_0(6))
    expect(poly.faces).toHaveLength(8)
    // square base of side 2*sqrt(2) with apices 1.83 and 2.39 above/below it
    expect(poly.volume).toBeCloseTo((1 / 3) * 8 * (1.83 + 2.39), 10)
  })

  test(`cation-cation bonds don't contaminate vertices (Ti-Ba in perovskites)`, () => {
    const sites = [
      ...octahedron_sites(`Ti`, `O`, [8, 8, 8], 1.95),
      // 8 Ba neighbors at the cube corners (8 +- 3.4 A) a noisy bond graph might bond to Ti
      ...cube_points(6.8).map((corner) => ({
        element: `Ba`,
        xyz: add_vec([4.6, 4.6, 4.6], corner),
      })),
    ]
    const structure = make_crystal(16, sites)
    const polyhedra = compute_polyhedra(structure, bonds_from(0, sites_after_0(14)))
    // one TiO6 octahedron: only the O vertices
    const shapes = polyhedra.map((poly) => [poly.center_element, poly.vertex_site_idxs.length])
    expect([shapes, polyhedra[0].faces.length]).toStrictEqual([[[`Ti`, 6]], 8])
  })

  // A spectator cation (Li) or a weakly bound one (lone-pair Bi: Bi-O at 2.7 A, norm ~1.26,
  // beside Zr-O at 2.0 A, norm ~0.83) is hidden next to a framework cation, and kept when it
  // is the sole cation (e.g. Li2O-like)
  test.each([
    [`Fe`, `Li`, 2.1],
    [`Zr`, `Bi`, 2.7],
  ])(`%s framework hides %s polyhedra, which render when sole`, (framework, hidden, dist) => {
    const structure = make_crystal(18, [
      ...octahedron_sites(framework, `O`, [4, 4, 4], 2.0),
      ...octahedron_sites(hidden, `O`, [12, 12, 12], dist),
    ])
    const bonds = [...octahedral_bonds, ...bonds_from(7, [8, 9, 10, 11, 12, 13])]
    const centers = (opts: Parameters<typeof compute_polyhedra>[2] = {}) =>
      compute_polyhedra(structure, bonds, opts).map((poly) => poly.center_element)
    expect(centers()).toStrictEqual([framework])
    // force-include restores the spectator
    if (hidden === `Li`) {
      expect(centers({ included_center_elements: [`Li`] }).toSorted()).toStrictEqual([
        `Fe`,
        `Li`,
      ])
    }
    const sole = make_crystal(18, octahedron_sites(hidden, `O`, [4, 4, 4], dist))
    expect(compute_polyhedra(sole, octahedral_bonds)).toHaveLength(1)
  })

  test(`spectator suppression is composition-based, not candidate-based`, () => {
    // Fe present but truncated (1 bond only): Li still hidden so boundary
    // truncation doesn't promote alkali clutter
    const structure = make_crystal(18, [
      ...octahedron_sites(`Li`, `O`, [4, 4, 4], 2.1),
      { element: `Fe`, xyz: [12, 12, 12] as Vec3 },
      { element: `O`, xyz: [14, 12, 12] as Vec3 },
    ])
    const bonds = [...octahedral_bonds, make_bond(7, 8)]
    expect(compute_polyhedra(structure, bonds)).toHaveLength(0)
  })

  test(`max_neighbors caps high-CN polyhedra (BaO12 cuboctahedra)`, () => {
    // Ba with 12 O neighbors (cuboctahedron) - exceeds the default cap of 8
    const half = 2.85 / Math.sqrt(2)
    // 12 cuboctahedron vertices: all (±h, ±h, 0) permutations
    const cubo_offsets = [-half, half].flatMap((off_a) =>
      [-half, half].flatMap((off_b) => [
        [off_a, off_b, 0],
        [off_a, 0, off_b],
        [0, off_a, off_b],
      ]),
    )
    const structure = make_crystal(16, [
      { element: `Ba`, xyz: [8, 8, 8] as Vec3 },
      ...cubo_offsets.map((off) => ({ element: `O`, xyz: add_vec([8, 8, 8], off) })),
    ])
    const bonds = bonds_from(0, sites_after_0(12))
    expect(compute_polyhedra(structure, bonds)).toHaveLength(0)
    const uncapped = compute_polyhedra(structure, bonds, { max_neighbors: 12 })
    expect(uncapped.map((poly) => poly.vertex_site_idxs.length)).toStrictEqual([12])
    // force-include bypasses the CN cap (explicit user request beats heuristic)
    const included = compute_polyhedra(structure, bonds, { included_center_elements: [`Ba`] })
    expect(included.map((poly) => poly.center_element)).toStrictEqual([`Ba`])
  })

  test(`is_spectator_center classifies alkali + heavy alkaline earths`, () => {
    for (const elem of [`Li`, `Na`, `K`, `Cs`, `Ca`, `Sr`, `Ba`]) {
      expect(is_spectator_center(elem), elem).toBe(true)
    }
    for (const elem of [`Mg`, `Be`, `Fe`, `Ti`, `P`, `Si`, `O`, `Bi`]) {
      expect(is_spectator_center(elem), elem).toBe(false)
    }
  })
})

describe(`merge_polyhedra_buffers`, () => {
  const poly_from_hull = (points: Vec3[]): Polyhedron => {
    const hull = convex_hull_3d(points)
    return {
      center_site_idx: 0,
      center_orig_idx: 0,
      center_element: `Na`,
      vertices: hull.vertices,
      vertex_site_idxs: hull.input_idxs.map((idx) => idx + 1),
      faces: hull.faces,
      volume: hull.volume,
    }
  }

  // A batch of disjoint triangles is what convex_hull_3d produces when it fails to close a
  // manifold, which the 3F/2 edge budget assumes: N of them need 3N edges on a ceil(1.5 N) pool
  // oxfmt-ignore
  const loose_triangles = (n_tri: number): Polyhedron => ({
    center_site_idx: 7, center_orig_idx: 7, center_element: `Fe`, volume: 0,
    vertices: Array.from({ length: n_tri * 3 }, (_un, idx) => [idx, (idx % 3) ** 2, 0] as Vec3),
    vertex_site_idxs: Array.from({ length: n_tri * 3 }, (_un, idx) => idx),
    faces: Array.from({ length: n_tri }, (_un, idx): [number, number, number] => [idx * 3, idx * 3 + 1, idx * 3 + 2]),
  })

  // Placed FIRST, so what follows can only land at the rewound offset 0: a bad hull costs its
  // own polyhedron, not the whole scene render. And the budget check must count the edges the
  // write loop emits, not every undirected edge, or a hull that fits is dropped and blamed on
  // the budget - silent, and green without the second row.
  test.each([
    // 10 loose need 30 edges on ceil(1.5 * 18) = 27; the octahedron's 12 real edges survive
    [`overflowing hull is dropped whole`, 10, octahedron_points, 8, 12, true],
    // 2 loose take 6 of ceil(1.5 * 14) = 21, leaving 15: the cube's 12 drawn edges fit (its 6
    // coplanar quad diagonals are skipped), the 18 an over-count would charge do not
    [`hull that fits is kept`, 2, cube_points(1), 14, 18, false],
  ])(`%s`, (_label, n_loose, hull_pts, n_triangles, n_edges, warns) => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const buffers = merge_polyhedra_buffers(
      [loose_triangles(n_loose), poly_from_hull(hull_pts)],
      custom_red,
    )
    expect(buffers.triangle_count).toBe(n_triangles)
    expect(buffers.positions).toHaveLength(n_triangles * 9)
    expect(buffers.colors).toHaveLength(n_triangles * 9)
    expect(buffers.edge_count).toBe(n_edges)
    expect(buffers.edge_positions).toHaveLength(n_edges * 6)
    expect(buffers.edge_colors).toHaveLength(n_edges * 6)
    expect(warn.mock.calls.map(([msg]) => msg)).toStrictEqual(
      warns ? [expect.stringContaining(`site 8`)] : [],
    )
  })

  test(`fills the color buffer with linear CSS color`, () => {
    // same oracle as geometry.test.ts: three's own conversion, not numbers pinned from a run
    const expected_rgb = new Float32Array(new Color(`#57178f`).toArray())
    const { colors, edge_colors } = merge_polyhedra_buffers(
      [poly_from_hull(octahedron_points)],
      { mode: `custom`, color: `#57178f` },
    )
    for (const buffer of [colors, edge_colors]) {
      for (let idx = 0; idx < buffer.length; idx++) {
        expect(buffer[idx]).toBe(expected_rgb[idx % 3])
      }
    }
  })

  test(`per-vertex colors land on the matching corner positions`, () => {
    const poly = poly_from_hull(octahedron_points)
    // color the hull vertex at [1, 0, 0] red, everything else blue
    const target_idx = poly.vertices.findIndex(
      (vert) => vert[0] === 1 && vert[1] === 0 && vert[2] === 0,
    )
    // vertex_site_idxs are hull input idx + 1 (see poly_from_hull)
    const target_site = poly.vertex_site_idxs[target_idx]
    const buffers = merge_polyhedra_buffers([poly], {
      mode: `vertex`,
      site_color: (site_idx) => (site_idx === target_site ? `#ff0000` : `#0000ff`),
    })
    for (const [positions, colors] of [
      [buffers.positions, buffers.colors],
      [buffers.edge_positions, buffers.edge_colors],
    ]) {
      for (let off = 0; off < positions.length; off += 3) {
        const is_target =
          positions[off] === 1 && positions[off + 1] === 0 && positions[off + 2] === 0
        expect(colors[off]).toBe(is_target ? 1 : 0) // red channel
        expect(colors[off + 1]).toBe(0) // green channel
        expect(colors[off + 2]).toBe(is_target ? 0 : 1) // blue channel
      }
    }
  })

  test(`normals match computeVertexNormals bit for bit, degenerate faces included`, () => {
    // skewed, jittered hull: no axis-aligned faces, float32 rounding matters
    const skewed = cube_points(1.7).map(([pos_x, pos_y, pos_z], idx): Vec3 => [
      pos_x + 0.31 * pos_y + 0.013 * Math.sin(idx),
      pos_y + 0.17 * pos_z + 0.011 * Math.cos(idx),
      pos_z + 0.23 * pos_x,
    ])
    const sliver = {
      ...loose_triangles(1),
      vertices: [0, 1, 2].map((val): Vec3 => [val, val, val]),
    }
    const buffers = merge_polyhedra_buffers(
      [poly_from_hull(skewed), poly_from_hull(octahedron_points), sliver],
      custom_red,
    )
    const reference = new BufferGeometry().setAttribute(
      `position`,
      new BufferAttribute(buffers.positions, 3),
    )
    reference.computeVertexNormals()
    expect(buffers.normals).toStrictEqual(reference.getAttribute(`normal`).array)
    expect(Array.from(buffers.normals.slice(-9))).toStrictEqual(Array(9).fill(0))
  })

  test.each([`vertex`, `center`] as const)(
    `%s colors resolve once per distinct site`,
    (mode) => {
      // two octahedra sharing vertex sites 1-6, centers at sites 0 and 7
      const first = poly_from_hull(octahedron_points)
      const second = { ...first, center_site_idx: 7 }
      const site_color = vi.fn((site_idx: number) => (site_idx % 2 ? `#ff0000` : `#0000ff`))
      const { colors } = merge_polyhedra_buffers([first, second], { mode, site_color })
      const sites = mode === `vertex` ? first.vertex_site_idxs : [0, 7]
      const by_idx = (left: number, right: number) => left - right
      expect(
        site_color.mock.calls.map(([site_idx]) => site_idx).toSorted(by_idx),
      ).toStrictEqual(sites.toSorted(by_idx))
      // center mode paints each polyhedron entirely in its center's color (0 blue, 7 red)
      if (mode === `center`) {
        for (let idx = 0; idx < colors.length; idx += 3)
          expect(colors[idx]).toBe(idx < colors.length / 2 ? 0 : 1)
      }
    },
  )

  test(`update_polyhedra_faces rewrites one geometry in place and replaces it 1.5x larger`, () => {
    const merged = (hulls: Vec3[][], shift: number) => {
      const polys = hulls.map((pts) =>
        poly_from_hull(
          pts.map(([pos_x, pos_y, pos_z]): Vec3 => [pos_x + shift, pos_y, pos_z]),
        ),
      )
      return merge_polyhedra_buffers(polys, custom_red)
    }
    const big = merged([octahedron_points, octahedron_points], 0) // 16 triangles
    const geometry = update_polyhedra_faces(null, big)
    expect(geometry.getAttribute(`position`).count).toBe(48)
    const small = merged([octahedron_points], 5) // 8 triangles, shifted +x
    const dispose = vi.spyOn(geometry, `dispose`)
    expect(update_polyhedra_faces(geometry, small)).toBe(geometry)
    expect(dispose).not.toHaveBeenCalled()
    expect(geometry.drawRange).toStrictEqual({ start: 0, count: 24 })
    for (const [name, values] of [
      [`position`, small.positions],
      [`normal`, small.normals],
      [`color`, small.colors],
    ] as const) {
      const attribute = geometry.getAttribute(name)
      if (!(attribute instanceof BufferAttribute)) throw new TypeError(`Expected ${name}`)
      expect(attribute.array.slice(0, values.length)).toStrictEqual(values)
      expect(attribute.updateRanges).toStrictEqual([{ start: 0, count: values.length }])
    }
    // bounds follow the drawn octahedron at x = 5 +- 1, not the stale capacity left at x = 0
    expect(geometry.boundingBox?.min.toArray()).toStrictEqual([4, -1, -1])
    expect(geometry.boundingSphere?.center.toArray()).toStrictEqual([5, 0, 0])
    const grown = update_polyhedra_faces(
      geometry,
      merged([octahedron_points, octahedron_points, octahedron_points], 0),
    )
    expect(grown).not.toBe(geometry)
    expect(grown.getAttribute(`normal`).count).toBe(72) // max(72, 1.5 * 48)
    expect(dispose).toHaveBeenCalledOnce()
  })

  test(`empty input yields empty buffers`, () => {
    const buffers = merge_polyhedra_buffers([], custom_red)
    expect(buffers.triangle_count).toBe(0)
    expect(buffers.positions).toHaveLength(0)
    expect(buffers.edge_count).toBe(0)
    expect(buffers.edge_colors).toHaveLength(0)
  })
})

// Settings map to detection options with schema defaults; crossed CN sliders widen the cap
// rather than leaving an empty window, and element lists are copies safe to post to a worker
test(`polyhedra_options_from`, () => {
  const { polyhedra_neighbor_mode, polyhedra_min_neighbors, polyhedra_max_neighbors } =
    DEFAULTS.structure
  expect(polyhedra_options_from({})).toStrictEqual({
    neighbor_mode: polyhedra_neighbor_mode,
    min_neighbors: polyhedra_min_neighbors,
    max_neighbors: polyhedra_max_neighbors,
    excluded_center_elements: [],
    included_center_elements: [],
  })
  const excluded_elements = [`Ti`]
  const options = polyhedra_options_from({
    polyhedra_min_neighbors: 10,
    polyhedra_max_neighbors: 6,
    polyhedra_neighbor_mode: `bonded`,
    polyhedra_excluded_elements: excluded_elements,
  })
  expect(options).toMatchObject({
    neighbor_mode: `bonded`,
    min_neighbors: 10,
    max_neighbors: 10,
  })
  expect(options.excluded_center_elements).toStrictEqual(excluded_elements)
  expect(options.excluded_center_elements).not.toBe(excluded_elements)
})
