import { IDENTITY_3X3, type Matrix3x3, type Vec3 } from '#lib/math.ts'
import { compute_coordination_nums } from '#lib/coordination/compute-coordination.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import {
  type BondGraph,
  atom_nodes,
  bond_graph,
  contract_bridges,
  graph_site_count,
  node_sites,
} from '#lib/structure/bond-graph.ts'
import { parse_cif } from '#lib/structure/parse.ts'
import type { BarMode } from '#lib/plot/core/types.ts'
import { structure_bond_graph } from '#lib/topology/graph.ts'
import { net_name } from '#lib/topology/nets.ts'
import { ring_overlay, shell_overlay } from '#lib/topology/overlay.ts'
import type { TopologyOverlayData } from '#lib/topology/overlay.ts'
import TopologyOverlay from '#lib/topology/TopologyOverlay.svelte'
import TopologyPlot from '#lib/topology/TopologyPlot.svelte'
import { ring_statistics, site_rings } from '#lib/topology/rings.ts'
import {
  coordination_sequences,
  coordination_shells,
  shell_bonds,
  shell_sizes,
} from '#lib/topology/shells.ts'
import quartz_cif from '#site/structures/quartz-alpha.cif?raw'
import { tick } from 'svelte'
import { InstancedMesh } from 'three/webgpu'
import { describe, expect, test, vi } from 'vite-plus/test'
import { threlte_stub } from '../isosurface/threlte-stub.ts'
import { bind_props, mount_in_test, mount_sized, set_select } from '../setup.ts'
import {
  FCC_FACE_CENTRES,
  fcc_cell,
  make_crystal,
  make_molecule,
  make_rocksalt,
} from '../test-fixtures.ts'

vi.mock(`@threlte/core`, async (original) =>
  (await import(`../isosurface/threlte-stub.ts`)).mock_threlte_core(original),
)

// a bond mesh first drawn with no bond shown had no instanceColor, so its shader drew later
// bonds white
test(`the overlay's bond mesh has instance colors before any bond shows`, () => {
  const data: TopologyOverlayData = {
    site_idxs: Int32Array.of(0, 1),
    positions: Float64Array.of(0, 0, 0, 1.6, 0, 0),
    bonds: Uint32Array.of(0, 1),
    bond_colors: [`red`],
    faces: [],
  }
  const structure = parse_cif(quartz_cif)
  mount_in_test(TopologyOverlay, { data, structure, site_radius: () => 1, n_atoms: 1 })
  const [mesh] = threlte_stub.nodes.flatMap(({ props }) =>
    props.is instanceof InstancedMesh && props.is.geometry.type === `CylinderGeometry`
      ? [props.is]
      : [],
  )
  expect(mesh.count).toBe(0)
  expect(mesh.instanceColor).not.toBeNull()
})

const degrees = ({ offsets }: BondGraph): number[] =>
  Array.from({ length: offsets.length - 1 }, (_unused, idx) => offsets[idx + 1] - offsets[idx])
// Bonds every `element` pair up to `max_length` Å apart
const net_bonding = (element: string, max_length: number) =>
  ({
    strategy: `pair_cutoffs`,
    bonding_options: { pair_cutoffs: { [`${element}-${element}`]: [0, max_length] } },
  }) as const
const net_graph = (structure: AnyStructure, element: string, max_length: number) =>
  structure_bond_graph(structure, net_bonding(element, max_length))

// Ideal nets by their RCSR symbol, each with one kind of vertex
const diamond = make_crystal(
  3.567,
  [0, 0.25].flatMap((offset) =>
    FCC_FACE_CENTRES.map(([frac_a, frac_b, frac_c]) => ({
      element: `C`,
      abc: [frac_a + offset, frac_b + offset, frac_c + offset] as Vec3,
    })),
  ),
)
// Im-3m 12d with 3.1 Å edges: the zeolite framework of sodalite
// oxfmt-ignore
const sodalite = make_crystal(3.1 * 2 * Math.SQRT2, ([
  [0.25, 0, 0.5], [0.75, 0, 0.5], [0.5, 0.25, 0], [0.5, 0.75, 0], [0, 0.5, 0.25], [0, 0.5, 0.75],
  [0.75, 0.5, 0], [0.25, 0.5, 0], [0, 0.75, 0.5], [0, 0.25, 0.5], [0.5, 0, 0.75], [0.5, 0, 0.25],
] as Vec3[]).map((abc) => ({ element: `Si`, abc })))
const polonium = make_crystal(3.35, [{ element: `Po`, abc: [0, 0, 0] }])
// Carbon atoms `bond_length` Å apart at `fracs` of a cubic (edge length) or other cell
const carbon_net = (lattice: number | Matrix3x3, bond_length: number, fracs: Vec3[]) =>
  net_graph(
    make_crystal(
      lattice,
      fracs.map((abc) => ({ element: `C`, abc })),
    ),
    `C`,
    1.05 * bond_length,
  )
const hexagonal = (len_a: number, len_c: number): Matrix3x3 => [
  [len_a, 0, 0],
  [-len_a / 2, (len_a * Math.sqrt(3)) / 2, 0],
  [0, 0, len_c],
]
const ideal_c = Math.sqrt(8 / 3) // c/a of close-packed spheres and of ideal lonsdaleite
// oxfmt-ignore
const nets = {
  dia: net_graph(diamond, `C`, 1.6),
  pcu: net_graph(polonium, `Po`, 3.4),
  fcu: net_graph(fcc_cell(3.61), `Cu`, 2.7),
  sod: net_graph(sodalite, `Si`, 3.2),
  bcu: carbon_net(2, Math.sqrt(3), [[0, 0, 0], [0.5, 0.5, 0.5]]),
  hcp: carbon_net(hexagonal(2, 2 * ideal_c), 2, [[1 / 3, 2 / 3, 0.25], [2 / 3, 1 / 3, 0.75]]),
  // puckered layers stacked eclipsed, where diamond staggers them
  lon: carbon_net(hexagonal(2, 2 * ideal_c), 0.75 * ideal_c, [
    [1 / 3, 2 / 3, 1 / 16], [2 / 3, 1 / 3, 9 / 16], [2 / 3, 1 / 3, 15 / 16], [1 / 3, 2 / 3, 7 / 16],
  ]),
  // NbO: both atom kinds are square-planar vertices
  nbo: carbon_net(2, 1, [[0.5, 0, 0], [0, 0.5, 0], [0, 0, 0.5], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]]),
  hcb: carbon_net(hexagonal(2, 9), 2 / Math.sqrt(3), [[1 / 3, 2 / 3, 0], [2 / 3, 1 / 3, 0]]),
  sql: carbon_net([[2, 0, 0], [0, 2, 0], [0, 0, 9]], 2, [[0, 0, 0]]),
  hxl: carbon_net(hexagonal(2, 9), 2, [[0, 0, 0]]),
  qtz: structure_bond_graph(parse_cif(quartz_cif), { contract_bridges: true }),
}

const bond = (site_idx_1: number, site_idx_2: number, cell_shift?: Vec3) => ({
  site_idx_1,
  site_idx_2,
  cell_shift,
  pos_1: [0, 0, 0] as Vec3,
  pos_2: [0, 0, 0] as Vec3,
  bond_length: 2,
})
// A molecule's graph from its bonded site pairs
const pair_graph = (n_sites: number, pairs: readonly (readonly [number, number])[]) =>
  bond_graph(
    pairs.map(([site_1, site_2]) => bond(site_1, site_2)),
    n_sites,
  )
// `count` sites in a ring, numbered from `first`
const cycle = (first: number, count: number, stride = 1): [number, number][] =>
  Array.from({ length: count }, (_unused, idx) => [
    first + idx,
    first + ((idx + stride) % count),
  ])
const spokes = (count: number, first_1: number, first_2: number): [number, number][] =>
  Array.from({ length: count }, (_unused, idx) => [first_1 + idx, first_2 + idx])
// Carbon hexagons of 1.4 Å bonds sharing an edge, `count` in a row
const fused_hexagons = (count: number) => {
  const atoms = new Map<string, Vec3>()
  for (let ring = 0; ring < count; ring++) {
    for (let corner = 0; corner < 6; corner++) {
      const angle = (Math.PI / 3) * corner + Math.PI / 6
      const xyz: Vec3 = [
        1.4 * (Math.cos(angle) + ring * Math.sqrt(3)),
        1.4 * Math.sin(angle),
        0,
      ]
      atoms.set(xyz.map((coord) => coord.toFixed(6)).join(`,`), xyz)
    }
  }
  return make_molecule([...atoms.values()].map((xyz) => [`C`, xyz]))
}

// oxfmt-ignore
const molecules = {
  cube: pair_graph(8, [...cycle(0, 4), ...cycle(4, 4), ...spokes(4, 0, 4)]),
  k4: pair_graph(4, [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]),
  k33: pair_graph(6, [0, 1, 2].flatMap((left) => [3, 4, 5].map((right) => [left, right] as const))),
  pentagonal_prism: pair_graph(10, [...cycle(0, 5), ...cycle(5, 5), ...spokes(5, 0, 5)]),
  petersen: pair_graph(10, [...cycle(0, 5), ...cycle(5, 5, 2), ...spokes(5, 0, 5)]),
  // two pentagon caps joined through a zigzag belt of 10
  dodecahedron: pair_graph(20, [
    ...cycle(0, 5), ...cycle(15, 5), ...cycle(5, 10),
    ...Array.from({ length: 5 }, (_unused, idx): [number, number] => [idx, 5 + 2 * idx]),
    ...Array.from({ length: 5 }, (_unused, idx): [number, number] => [15 + idx, 6 + 2 * idx]),
  ]),
  naphthalene: net_graph(fused_hexagons(2), `C`, 1.5),
  anthracene: net_graph(fused_hexagons(3), `C`, 1.5),
}

// Every ring through `site_idx` of a molecule's graph by brute force: each simple cycle of up
// to `max_size` sites, kept when no two of its sites are closer through the graph than around
// it. Returned as sorted site lists.
function brute_force_rings(graph: BondGraph, site_idx: number, max_size: number): string[] {
  const n_sites = graph.offsets.length - 1
  const bonded = (site: number) =>
    graph.neighbors.subarray(graph.offsets[site], graph.offsets[site + 1])
  const distances = Array.from({ length: n_sites }, (_unused, start) => {
    const from_start = Array<number>(n_sites).fill(Infinity)
    from_start[start] = 0
    const queue = [start]
    for (const site of queue) {
      for (const next of bonded(site)) {
        if (from_start[next] !== Infinity) continue
        from_start[next] = from_start[site] + 1
        queue.push(next)
      }
    }
    return from_start
  })
  const rings = new Set<string>()
  const extend = (path: number[]): void => {
    for (const next of bonded(path.at(-1) ?? site_idx)) {
      if (next === site_idx && path.length > 2) {
        const primitive = path.every((site_1, idx_1) =>
          path.every((site_2, idx_2) => {
            const around = Math.abs(idx_1 - idx_2)
            return distances[site_1][site_2] === Math.min(around, path.length - around)
          }),
        )
        if (primitive) rings.add(path.toSorted((site_1, site_2) => site_1 - site_2).join(`,`))
      } else if (!path.includes(next) && path.length < max_size) extend([...path, next])
    }
  }
  extend([site_idx])
  return [...rings].toSorted()
}

describe(`coordination shells`, () => {
  // each net built from its geometry walks as the RCSR tabulates it: pcu and fcu follow the
  // closed forms 4k² + 2 and 10k² + 2
  test.each(Object.entries(nets))(`every %s vertex has the net's sequence`, (name, graph) => {
    expect(net_name(graph)).toBe(name)
  })

  test(`a net is named only when all its vertices share a listed sequence`, () => {
    expect(net_name(molecules.cube)).toBeUndefined()
    expect(net_name(bond_graph([], 3))).toBeUndefined()
    // a pcu vertex beside a separate sql vertex: the first alone would name the graph pcu
    const axes: Vec3[] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]
    const mixed = bond_graph(
      [...axes.map((shift) => bond(0, 0, shift)), bond(1, 1, axes[0]), bond(1, 1, axes[1])],
      2,
    )
    expect(coordination_sequences(mixed, 2)).toStrictEqual([
      [6, 18],
      [4, 8],
    ])
    expect(net_name(mixed)).toBeUndefined()
  })

  test(`shells list each periodic image once and their bonds join adjacent shells`, () => {
    const shells = coordination_shells(nets.dia, 3, 4)
    expect(shell_sizes(shells)).toStrictEqual([4, 12, 24, 42])
    expect([...shells.offsets]).toStrictEqual([0, 1, 5, 17, 41, 83])
    expect([shells.sites[0], ...shells.shifts.slice(0, 3)]).toStrictEqual([3, 0, 0, 0])
    const nodes = Array.from(shells.sites, (site_idx, node) =>
      [site_idx, ...shells.shifts.slice(3 * node, 3 * node + 3)].join(`,`),
    )
    expect(new Set(nodes).size).toBe(nodes.length)
    // diamond is bipartite, so no bond stays within a shell: 4 + 12 bonds reach shells 1 and 2
    const bonds = shell_bonds(nets.dia, coordination_shells(nets.dia, 3, 2))
    expect(bonds.length / 2).toBe(16)
    const shell_of = (node: number) => shells.offsets.findLastIndex((start) => start <= node)
    for (let idx = 0; idx < bonds.length; idx += 2) {
      expect(bonds[idx]).toBeLessThan(bonds[idx + 1])
      expect(shell_of(bonds[idx + 1]) - shell_of(bonds[idx])).toBe(1)
    }
    // each bond leaves an inner shell: 4 from the center, then 3 per node of shells 1 and 2,
    // and the 4 * 24 bonds of shell 3 less the 36 that reach it
    expect(shell_bonds(nets.dia, shells).length / 2).toBe(4 + 12 + 36 + 60)
  })

  // deep enough to outgrow the first table of atoms met, for a site and the one after it
  test.each([`dia`, `fcu`] as const)(`%s sequences count the atoms of its shells`, (net) => {
    const centers = [0, graph_site_count(nets[net]) - 1]
    expect(coordination_sequences(nets[net], 14, centers)).toStrictEqual(
      centers.map((site_idx) => shell_sizes(coordination_shells(nets[net], site_idx, 14))),
    )
  })

  test(`a molecule's shells end where its atoms do`, () => {
    const graph = net_graph(fused_hexagons(1), `C`, 1.5)
    expect(coordination_sequences(graph, 5)).toStrictEqual(
      Array.from({ length: 6 }, () => [2, 2, 1, 0, 0]),
    )
    expect(coordination_sequences(graph, 2, [4, 0])).toStrictEqual([
      [2, 2],
      [2, 2],
    ])
  })

  test.each([
    [`depth`, () => coordination_shells(nets.pcu, 0, 0), `shell depth`],
    [`fractional depth`, () => coordination_sequences(nets.pcu, 2.5), `shell depth`],
    [`site`, () => coordination_shells(nets.pcu, 1), `site index 1`],
    [`listed site`, () => coordination_sequences(nets.pcu, 3, [-1]), `site index -1`],
    // over 22 million atoms within 255 bonds of a simple cubic vertex
    [`shell size`, () => coordination_shells(nets.pcu, 0, 255), `walk past 1000000 atoms`],
    // an unbonded first site, then 1300 walks of 3871 atoms each: seconds on the thread they
    // would run on
    [
      `walk size`,
      () =>
        coordination_sequences(
          {
            offsets: Int32Array.from([0, ...nets.fcu.offsets]),
            neighbors: nets.fcu.neighbors.map((site_idx) => site_idx + 1),
            shifts: nets.fcu.shifts,
          },
          10,
          [0, ...Array<number>(1300).fill(1)],
        ),
      `walk past 5000000 atoms`,
    ],
  ])(`rejects a bad %s`, (_name, call, message) => {
    expect(call).toThrow(message)
  })
})

describe(`rings`, () => {
  // Rings through each vertex by size. dia: 12 hexagons. pcu: 12 squares and the 24 skew
  // hexagons of its 8 cubes (3 of a cube's 4 pass each corner). fcu: 24 triangles and the
  // 12 squares of its 6 octahedra. sod: the vertex symbol 4.4.6.6.6.6.
  // oxfmt-ignore
  test.each([
    [`dia`, 12, { 6: 12 }, { 6: 16 }],
    [`pcu`, 12, { 4: 12, 6: 24 }, { 4: 3, 6: 4 }],
    [`fcu`, 4, { 3: 24, 4: 12 }, { 3: 32, 4: 12 }],
    [`sod`, 6, { 4: 2, 6: 4 }, { 4: 6, 6: 8 }],
  ] as const)(`%s rings up to %i atoms`, (net, max_size, per_site, per_cell) => {
    const { per_site: counts, ring_counts } = ring_statistics(nets[net], max_size)
    expect(counts.size).toBe(nets[net].offsets.length - 1)
    for (const site_counts of counts.values())
      expect(Object.fromEntries(site_counts)).toStrictEqual(per_site)
    expect(Object.fromEntries(ring_counts)).toStrictEqual(per_cell)
  })

  test(`a ring is a closed walk of bonds from its unshifted first site`, () => {
    const graph = nets.sod
    const rings = site_rings(graph, 5, 6)
    expect(rings.map((ring) => ring.sites.length)).toStrictEqual([4, 4, 6, 6, 6, 6])
    const walks = new Set<string>()
    for (const { sites, shifts } of rings) {
      expect([sites[0], ...shifts[0]]).toStrictEqual([5, 0, 0, 0])
      const nodes = sites.map((site_idx, idx) => [site_idx, ...shifts[idx]].join(`,`))
      expect(new Set(nodes).size).toBe(nodes.length)
      walks.add(nodes.toSorted().join(`|`))
      for (const [idx, site_idx] of sites.entries()) {
        const next = (idx + 1) % sites.length
        const step = shifts[next].map((shift, axis) => shift - shifts[idx][axis])
        const slots = Array.from(
          { length: graph.offsets[site_idx + 1] - graph.offsets[site_idx] },
          (_unused, nth) => graph.offsets[site_idx] + nth,
        )
        const bonded = slots.some(
          (slot) =>
            graph.neighbors[slot] === sites[next] &&
            step.every((shift, axis) => graph.shifts[3 * slot + axis] === shift),
        )
        expect(bonded).toBe(true)
      }
    }
    expect(walks.size).toBe(rings.length)
  })

  // odd rings and rings with nothing across from a site are found by their own descent; the
  // perimeter of fused rings (10 and 14 atoms) has a shortcut through each shared bond
  // oxfmt-ignore
  test.each([
    [`cube`, { 4: 6, 6: 4 }, 10],
    [`k4`, { 3: 4 }, 10],
    [`k33`, { 4: 9 }, 10],
    [`pentagonal_prism`, { 4: 5, 5: 2 }, 10],
    [`petersen`, { 5: 12 }, 10],
    [`dodecahedron`, { 5: 12, 10: 6 }, 10],
    [`naphthalene`, { 6: 2 }, 14],
    [`anthracene`, { 6: 3 }, 14],
  ] as const)(`%s rings match a brute-force search`, (name, expected, max_size) => {
    const graph = molecules[name]
    expect(Object.fromEntries(ring_statistics(graph, max_size).ring_counts)).toStrictEqual(expected)
    for (let site_idx = 0; site_idx < graph.offsets.length - 1; site_idx++) {
      const found = site_rings(graph, site_idx, max_size).map(({ sites }) =>
        sites.toSorted((site_1, site_2) => site_1 - site_2).join(`,`),
      )
      expect(found.toSorted()).toStrictEqual(brute_force_rings(graph, site_idx, max_size))
    }
  })

  // random molecules of 6 to 11 atoms, from a fixed seed
  test(`rings of random graphs match a brute-force search`, () => {
    let state = 12345
    const random = (): number => (state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
    let n_rings = 0
    for (let trial = 0; trial < 60; trial++) {
      const n_sites = 6 + (trial % 6)
      const pairs: [number, number][] = []
      for (let site_1 = 0; site_1 < n_sites; site_1++)
        for (let site_2 = site_1 + 1; site_2 < n_sites; site_2++)
          if (random() < 2.4 / n_sites) pairs.push([site_1, site_2])
      const graph = pair_graph(n_sites, pairs)
      // largest sizes in no order, on one graph: what it keeps of earlier searches must
      // answer a smaller size and grow for a larger one
      const any_size = (): number => 3 + Math.floor(random() * (n_sites - 2))
      const max_sizes = [any_size(), any_size(), n_sites, any_size()]
      for (let site_idx = 0; site_idx < n_sites; site_idx++) {
        for (const max_size of max_sizes) {
          const found = site_rings(graph, site_idx, max_size).map(({ sites }) =>
            sites.toSorted((site_1, site_2) => site_1 - site_2).join(`,`),
          )
          expect(found.toSorted()).toStrictEqual(brute_force_rings(graph, site_idx, max_size))
          n_rings += found.length
        }
      }
      for (const max_size of max_sizes) {
        for (const [site_idx, counts] of ring_statistics(graph, max_size).per_site) {
          const expected = new Map<number, number>()
          for (const ring of brute_force_rings(graph, site_idx, max_size)) {
            const size = ring.split(`,`).length
            expected.set(size, (expected.get(size) ?? 0) + 1)
          }
          expect(counts).toStrictEqual(expected)
        }
      }
    }
    // the sample holds rings to compare, odd ones among them
    expect(n_rings).toBeGreaterThan(900)
  })

  test(`max_size bounds the rings found`, () => {
    expect(site_rings(nets.pcu, 0, 5).map((ring) => ring.sites.length)).toStrictEqual(
      Array(12).fill(4),
    )
    expect(site_rings(nets.dia, 0, 5)).toStrictEqual([])
    expect(() => site_rings(nets.dia, 0, 2)).toThrow(`max ring size`)
    expect(() => site_rings(nets.dia, 8)).toThrow(`site index 8`)
  })

  // A site's rings are kept with the graph, as the same list while a larger size adds none
  test(`a larger max_size searches only the sizes it adds`, () => {
    const stepped = { ...nets.fcu }
    for (let max_size = 3; max_size <= 9; max_size++) {
      expect(site_rings(stepped, 0, max_size)).toStrictEqual(
        site_rings({ ...nets.fcu }, 0, max_size),
      )
      expect(ring_statistics(stepped, max_size)).toStrictEqual(
        ring_statistics({ ...nets.fcu }, max_size),
      )
    }
    // fcu holds 3- and 4-rings only
    expect(site_rings(stepped, 0, 9)).toBe(site_rings(stepped, 0, 4))
    expect(site_rings(stepped, 0, 3)).not.toBe(site_rings(stepped, 0, 4))
    // 8 triangles through each of the cell's 4 atoms, 3 atoms a triangle
    expect(ring_statistics(stepped, 3).ring_counts).toStrictEqual(new Map([[3, 32]]))
    // another site's rings replace the kept ones
    const first = site_rings(stepped, 0, 4)
    expect(site_rings(stepped, 1, 4)).toHaveLength(first.length)
    expect(site_rings(stepped, 0, 4)).toStrictEqual(first)
  })

  // A triangle, then 2000 separate simple cubic lattices in one cell: every lattice site's ball
  // of 7 bonds holds 575 atoms, 1.15 million between them
  test(`a search too large for its thread is refused before it starts`, () => {
    const lattice = (site_idx: number) =>
      [0, 1, 2].map((axis) =>
        bond(site_idx, site_idx, [0, 1, 2].map((other) => Number(other === axis)) as Vec3),
      )
    const crowded = bond_graph(
      [
        ...cycle(0, 3).map(([site_1, site_2]) => bond(site_1, site_2)),
        ...Array.from({ length: 2000 }, (_unused, idx) => lattice(3 + idx)).flat(),
      ],
      2003,
    )
    expect(() => ring_statistics(crowded, 14)).toThrow(/^walk past 1000000 atoms/)
    // the refused search counted nothing a smaller one could count again
    expect(ring_statistics(crowded, 4)).toStrictEqual(ring_statistics({ ...crowded }, 4))
    // the cap counts the atoms walked, not the first site's ball times the number of sites
    const sparse = bond_graph(
      [
        ...lattice(0),
        ...Array.from({ length: 2000 }, (_unused, idx) => bond(1 + 2 * idx, 2 + 2 * idx)),
      ],
      4001,
    )
    expect(ring_statistics(sparse, 14).ring_counts).toStrictEqual(
      ring_statistics(nets.pcu, 14).ring_counts,
    )
    // one site's rings reach only its own lattice
    const rings = site_rings(crowded, 2002, 14)
    expect(new Set(rings.flatMap((ring) => ring.sites))).toStrictEqual(new Set([2002]))
    expect(rings.map((ring) => ring.sites.length)).toStrictEqual(
      site_rings(nets.pcu, 0, 14).map((ring) => ring.sites.length),
    )
  })
})

describe(`bond graph`, () => {
  test(`degrees match coordination numbers`, () => {
    const rocksalt = make_rocksalt()
    const graph = structure_bond_graph(rocksalt)
    const { coordination_nums } = compute_coordination_nums(rocksalt)
    expect(degrees(graph)).toStrictEqual(coordination_nums)
    expect(coordination_nums).toStrictEqual(Array(8).fill(6))
    // kept with the structure while the options repeat, so its analyses share one graph
    expect(structure_bond_graph(rocksalt, { strategy: `electroneg_ratio` })).toBe(graph)
    expect(structure_bond_graph(rocksalt, { contract_bridges: true })).not.toBe(graph)
    // bonded through the lattice's periodic axes, whatever pbc the options carry
    const drawn = { bonding_options: { pbc: [false, false, false] } } as const
    expect(degrees(structure_bond_graph(rocksalt, drawn))).toStrictEqual(coordination_nums)
  })

  test(`a bond to a site's own image is a neighbor ahead and one behind`, () => {
    const { offsets, neighbors, shifts } = nets.pcu
    expect([...offsets]).toStrictEqual([0, 6])
    expect([...neighbors]).toStrictEqual(Array(6).fill(0))
    const images = Array.from({ length: 6 }, (_unused, slot) =>
      shifts.slice(3 * slot, 3 * slot + 3).join(`,`),
    )
    expect(images.toSorted()).toStrictEqual([
      `-1,0,0`,
      `0,-1,0`,
      `0,0,-1`,
      `0,0,1`,
      `0,1,0`,
      `1,0,0`,
    ])
  })

  test(`split partial sites fold into one node`, () => {
    const split = make_crystal(4, [
      { element: `Fe`, abc: [0, 0, 0], occu: 0.5 },
      { element: `Mn`, abc: [0, 0, 0], occu: 0.5 },
      { element: `O`, abc: [0.5, 0, 0] },
    ])
    expect([...(atom_nodes(split.sites) ?? [])]).toStrictEqual([0, 0, 2])
    expect(atom_nodes(make_rocksalt().sites)).toBeUndefined()
    // Fe-O and Mn-O coincide once folded, the Fe-Mn bond joins a node to itself
    const bonds = [bond(0, 2), bond(1, 2), bond(0, 1), bond(2, 1, [1, 0, 0])]
    const folded = bond_graph(bonds, 3, atom_nodes(split.sites))
    expect(degrees(folded)).toStrictEqual([2, 0, 2])
    expect([...folded.neighbors]).toStrictEqual([2, 2, 0, 0])
    expect([...folded.shifts]).toStrictEqual([0, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0])
    expect(degrees(bond_graph(bonds, 3))).toStrictEqual([2, 3, 3])
    // rings and sequences are found once per atom, a split site walking as its node: a
    // triangle whose first corner is split in two
    const triangle = bond_graph([bond(0, 1), bond(1, 3), bond(3, 2)], 4, [0, 1, 0, 3])
    expect(node_sites(triangle)).toStrictEqual([0, 1, 3])
    const stats = ring_statistics(triangle, 6)
    expect(Object.fromEntries(stats.ring_counts)).toStrictEqual({ 3: 1 })
    expect(
      [...stats.per_site].map(([site_idx, counts]) => [site_idx, counts.get(3)]),
    ).toStrictEqual([
      [0, 1],
      [1, 1],
      [3, 1],
    ])
    expect(site_rings(triangle, 2, 6)[0].sites).toStrictEqual([0, 1, 3])
    expect(coordination_sequences(triangle, 2).join(`|`)).toBe(`2,0|2,0|2,0|2,0`)
    // a repeated bond, also listed from its other end, is one neighbor
    const repeated = [...bonds, bond(1, 2, [-1, 0, 0]), bond(0, 2)]
    expect(bond_graph(repeated, 3)).toStrictEqual(bond_graph(bonds, 3))
  })
})

describe(`bridge contraction`, () => {
  // an atom at the middle of every bond of `net`'s cell: O between the Si of a silicate
  const bridged = (n_sites: number, pairs: [number, number, Vec3?][]) =>
    bond_graph(
      pairs.flatMap(([site_1, site_2, shift], idx) => [
        bond(site_1, n_sites + idx),
        bond(n_sites + idx, site_2, shift),
      ]),
      n_sites + pairs.length,
    )
  // oxfmt-ignore
  test.each([
    // ideal cristobalite: Si on the two diamond sites of the primitive cell
    [`dia`, 2, [[0, 1], [0, 1, [-1, 0, 0]], [0, 1, [0, -1, 0]], [0, 1, [0, 0, -1]]]],
    // ReO3: every O joins a Re to its own image
    [`pcu`, 1, [[0, 0, [1, 0, 0]], [0, 0, [0, 1, 0]], [0, 0, [0, 0, 1]]]],
  ] as [string, number, [number, number, Vec3?][]][])(
    `bridges between the vertices of %s contract to its edges`,
    (name, n_sites, pairs) => {
      const graph = bridged(n_sites, pairs)
      expect(net_name(graph)).toBeUndefined()
      const net = contract_bridges(graph)
      expect(net_name(net)).toBe(name)
      // bridges keep their index and leave the net
      expect(net.offsets).toHaveLength(graph.offsets.length)
      expect(node_sites(net)).toStrictEqual(Array.from({ length: n_sites }, (_unused, idx) => idx))
      expect(degrees(net).slice(0, n_sites)).toStrictEqual(Array(n_sites).fill(2 * pairs.length / n_sites))
    },
  )

  // oxfmt-ignore
  test.each([
    [`a ring of two-bonded atoms`, 6, cycle(0, 6)],
    [`a chain`, 4, [[0, 1], [1, 2], [2, 3]]],
    [`CO2`, 3, [[0, 1], [1, 2]]],
    // a silanol's O (site 3) joins Si (site 0) to a one-bonded H
    [`an atom before a chain end`, 5, [[0, 1], [0, 2], [0, 3], [3, 4]]],
  ] as [string, number, [number, number][]][])(`%s has no bridge`, (_name, n_sites, pairs) => {
    const graph = pair_graph(n_sites, pairs)
    expect(contract_bridges(graph)).toStrictEqual(graph)
  })

  test(`bridges are whole runs of two-bonded atoms between atoms of three or more bonds`, () => {
    // a cyanide link: metal (site 0) to its image along each axis through C and N
    const cyanide = bond_graph(
      IDENTITY_3X3.flatMap((shift, axis) => [
        bond(0, 1 + 2 * axis),
        bond(1 + 2 * axis, 2 + 2 * axis),
        bond(2 + 2 * axis, 0, shift),
      ]),
      7,
    )
    expect(net_name(contract_bridges(cyanide))).toBe(`pcu`)
    // a link of 20000 atoms along a, walked once from each end: from each of its atoms, seconds
    const n_links = 20000
    const chained = bond_graph(
      [
        bond(0, 0, [0, 1, 0]),
        bond(0, 0, [0, 0, 1]),
        ...Array.from({ length: n_links + 1 }, (_unused, idx) =>
          bond(idx, (idx + 1) % (n_links + 1), idx === n_links ? [1, 0, 0] : undefined),
        ),
      ],
      n_links + 1,
    )
    expect(net_name(contract_bridges(chained))).toBe(`pcu`)
    // a run that returns to the image it left is a loop, dropped with its atoms
    const looped = pair_graph(6, [
      [0, 1],
      [0, 2],
      [0, 3],
      [0, 4],
      [4, 5],
      [5, 0],
    ])
    expect(degrees(contract_bridges(looped))).toStrictEqual([3, 1, 1, 1, 0, 0])
    // a fold survives: bridges are found among the nodes
    const folded = bond_graph([bond(0, 2), bond(1, 2)], 3, [0, 0, 2])
    expect(contract_bridges(folded).node_of).toBe(folded.node_of)
    // two bridges between one pair leave one bond: sites 0 and 1 also bond 2 and 3
    const doubled = pair_graph(6, [
      [0, 4],
      [4, 1],
      [0, 5],
      [5, 1],
      [0, 2],
      [1, 3],
    ])
    const net = contract_bridges(doubled)
    expect(degrees(net)).toStrictEqual([2, 2, 1, 1, 0, 0])
    expect([...net.neighbors]).toStrictEqual([1, 2, 0, 3, 0, 1])
    // rings per atom count the vertices left: quartz has its 6 six-rings per Si
    const { per_site } = ring_statistics(nets.qtz, 6)
    expect([...per_site.keys()]).toStrictEqual([0, 1, 2])
    expect([...per_site.values()].map((counts) => counts.get(6))).toStrictEqual([6, 6, 6])
  })
})

describe(`overlays`, () => {
  const bond_lengths = ({ bonds, positions }: TopologyOverlayData): number[] =>
    Array.from({ length: bonds.length / 2 }, (_unused, idx) =>
      Math.hypot(
        ...[0, 1, 2].map(
          (axis) =>
            positions[3 * bonds[2 * idx] + axis] - positions[3 * bonds[2 * idx + 1] + axis],
        ),
      ),
    )

  test(`shell atoms sit at their periodic images, a bond length apart`, () => {
    const shells = coordination_shells(nets.pcu, 0, 2)
    const overlay = shell_overlay(polonium, nets.pcu, shells)
    expect([...overlay.site_idxs]).toStrictEqual(Array(25).fill(0))
    expect(Array.from(overlay.positions.slice(0, 3))).toStrictEqual([0, 0, 0])
    // one color per shell, each bond in its outer atom's
    expect(new Set(overlay.atom_colors).size).toBe(3)
    expect(overlay.atom_colors?.slice(1, 7)).toStrictEqual(
      Array(6).fill(overlay.atom_colors?.[1]),
    )
    expect(overlay.bond_colors.slice(0, 6)).toStrictEqual(
      Array(6).fill(overlay.atom_colors?.[1]),
    )
    for (const length of bond_lengths(overlay)) expect(length).toBeCloseTo(3.35, 12)
    const distances = Array.from({ length: 25 }, (_unused, atom) =>
      Math.hypot(...overlay.positions.subarray(3 * atom, 3 * atom + 3)),
    )
    expect(distances.slice(1, 7)).toStrictEqual(Array(6).fill(3.35))
    // anchoring moves every atom with the center
    const moved = shell_overlay(polonium, nets.pcu, shells, [1, -2, 3.35])
    expect(Array.from(moved.positions.slice(0, 3))).toStrictEqual([1, -2, 3.35])
    // the translation costs each coordinate at most an ulp (4.4e-16 at 3.35)
    for (const length of bond_lengths(moved)) expect(length).toBeCloseTo(3.35, 12)
  })

  test(`rings share atoms and bonds and leave atom colors to the elements`, () => {
    const overlay = ring_overlay(polonium, 0, site_rings(nets.pcu, 0, 4))
    // the center, its 6 neighbors and the 12 atoms across a square from it
    expect(overlay.site_idxs).toHaveLength(19)
    expect(overlay.bonds.length / 2).toBe(6 + 24)
    expect(overlay.faces.map((face) => face.atoms.length)).toStrictEqual(Array(12).fill(4))
    expect(new Set(overlay.bond_colors).size).toBe(1)
    expect(overlay.faces[0].color).toBe(overlay.bond_colors[0])
    expect(overlay.atom_colors).toBeUndefined()
    for (const length of bond_lengths(overlay)) expect(length).toBeCloseTo(3.35, 12)
    expect(overlay.site_idxs[0]).toBe(0)
    // a site without rings is still drawn, where the overlay marks it
    const lone = ring_overlay(polonium, 0, [], [1, -2, 3.35])
    expect(lone).toMatchObject({ faces: [], bond_colors: [], site_idxs: Int32Array.of(0) })
    expect([...lone.positions]).toStrictEqual([1, -2, 3.35])
  })
})

// Mounting BarPlot in happy-dom costs seconds, so every case here earns its mount
describe(`plots`, () => {
  const selector = `.bar-plot, .status-message, section`
  const hover_first_bar = async (root: Element): Promise<string> => {
    const bar = root.querySelector(`path[role="button"]`)
    expect(bar).toBeInstanceOf(SVGPathElement)
    bar?.dispatchEvent(new MouseEvent(`mousemove`, { bubbles: true }))
    await tick()
    return document.querySelector(`.plot-tooltip`)?.textContent?.replaceAll(/\s+/g, ` `) ?? ``
  }

  test(`TopologyPlot plots a listed site's shells and reports the hovered one`, async () => {
    const on_sites_hover = vi.fn()
    const props = { structures: diamond, ...net_bonding(`C`, 1.6), depth: 4, on_sites_hover }
    const root = await mount_sized(TopologyPlot, { ...props, site_indices: [3] }, { selector })
    expect(root.textContent).toContain(`Shell`)
    expect(await hover_first_bar(root)).toMatch(/C4 — Shell: 1 Atoms: 4/)
    const [[highlights]] = on_sites_hover.mock.calls
    expect(highlights).toHaveLength(1)
    expect(highlights[0]).toMatchObject({ structure: diamond, site_indices: [3] })
  })

  test(`TopologyPlot binds the bar mode picked in its controls`, async () => {
    const bound: { mode: BarMode } = { mode: `grouped` }
    const props = { structures: make_rocksalt(), show_controls: true, controls_open: true }
    const root = await mount_sized(TopologyPlot, bind_props(props, bound), { selector })
    const select = root.querySelector(`option[value="stacked"]`)?.closest(`select`)
    if (!select) throw new Error(`no bar mode select`)
    set_select(select, `stacked`)
    expect(bound.mode).toBe(`stacked`)
  })

  test(`TopologyPlot averages the shells of each element's sites`, async () => {
    const on_sites_hover = vi.fn()
    const props = { structures: make_rocksalt(), depth: 3, on_sites_hover }
    const root = await mount_sized(TopologyPlot, props, { selector })
    expect(await hover_first_bar(root)).toMatch(/Cl — Shell: 1 Atoms: 6/)
    expect(on_sites_hover.mock.lastCall?.[0]).toStrictEqual([
      expect.objectContaining({ site_indices: [4, 5, 6, 7] }),
    ])
  })

  test(`TopologyPlot counts rings per cell or atom and reports a bar's sites`, async () => {
    const on_sites_hover = vi.fn()
    const given = {
      kind: `rings` as const,
      structures: diamond,
      ...net_bonding(`C`, 1.6),
      max_size: 8,
      on_sites_hover,
    }
    const props = $state<typeof given & { normalize: `counts` | `per_atom` }>({
      ...given,
      normalize: `counts`,
    })
    const root = await mount_sized(TopologyPlot, props, { selector })
    expect(root.textContent).toContain(`Rings per Cell`)
    expect(await hover_first_bar(root)).toMatch(/Ring Size \(atoms\): 6 Rings per Cell: 16/)
    expect(on_sites_hover.mock.lastCall?.[0]).toStrictEqual([
      { label: `Structure`, structure: diamond, site_indices: [0, 1, 2, 3, 4, 5, 6, 7] },
    ])
    props.normalize = `per_atom`
    await tick()
    expect(root.textContent).toContain(`Rings per Atom`)
    // 16 rings over 8 atoms
    expect(await hover_first_bar(root)).toMatch(/Ring Size \(atoms\): 6 Rings per Atom: 2/)
  })

  test(`TopologyPlot names the search when a structure holds no rings`, async () => {
    const chain = make_molecule([
      [`C`, [0, 0, 0]],
      [`C`, [1.4, 0, 0]],
      [`C`, [2.8, 0, 0]],
    ])
    // an analyzed structure is not answered with the prompt to drop one
    const props = { structures: chain, ...net_bonding(`C`, 1.5), max_size: 7 }
    const root = await mount_sized(TopologyPlot, { kind: `rings`, ...props }, { selector })
    expect(root.parentElement?.textContent).toContain(`No rings of up to 7 atoms to display`)
  })
})
