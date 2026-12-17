// Mounts LatticePlanes against the recording Threlte stub: one fill mesh and one outline per
// family, disposed when the families change
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import LatticePlanes from '#lib/structure/LatticePlanes.svelte'
import { diagonal_matrix } from '#lib/structure/supercell.ts'
import Lattice from '#lib/structure/Lattice.svelte'
import SymmetryElements from '#lib/symmetry/SymmetryElements.svelte'
import type { ShowSymmetryKinds, SymmetryElement } from '#lib/symmetry/index.ts'
import { SYM_ELEM_COLORS, tile_symmetry_elements } from '#lib/symmetry/symmetry-elements.ts'
import type { LatticePlane } from '#lib/structure/lattice-planes.ts'
import { flushSync, mount, unmount } from 'svelte'
import { BufferGeometry, InstancedMesh, Vector3 } from 'three/webgpu'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import { threlte_stub } from '../isosurface/threlte-stub.ts'

vi.mock(`@threlte/core`, async (original) =>
  (await import(`../isosurface/threlte-stub.ts`)).mock_threlte_core(original),
)
vi.mock(`@threlte/extras`, async () => ({
  HTML: (await import(`../isosurface/ThrelteStub.svelte`)).default,
}))

// oxfmt-ignore
const cubic: Matrix3x3 = [[4, 0, 0], [0, 4, 0], [0, 0, 4]]

let teardown: (() => void) | undefined
afterEach(() => {
  teardown?.()
  teardown = undefined
  threlte_stub.reset()
})

const mount_planes = (planes: LatticePlane[]) => {
  const props = $state({ planes, lattice: cubic, supercell: math.IDENTITY_3X3 })
  const component = mount(LatticePlanes, { target: document.body, props })
  teardown = () => void unmount(component)
  flushSync()
  return { props, component }
}

const vertex_counts = (tag: string) =>
  threlte_stub.nodes
    .filter((node) => node.tag === tag)
    .map((node) => (node.props.geometry as BufferGeometry).getAttribute(`position`).count)

test(`cell surfaces and vectors reuse unchanged geometry and dispose replaced blocks independently`, async () => {
  const props = $state({ matrix: cubic, tiling: [2, 1, 1] as Vec3 })
  const component = mount(Lattice, { target: document.body, props })
  teardown = () => void unmount(component)
  flushSync()
  const geometries = () =>
    threlte_stub.nodes
      .filter((node) => node.tag === `Mesh` && node.props.geometry)
      .map((node) => node.props.geometry as BufferGeometry)
  // each cell vector arrow's shaft and head
  const arrow_args = () =>
    threlte_stub.nodes
      .filter(({ tag }) => tag === `CylinderGeometry` || tag === `ConeGeometry`)
      .map((node) => node.props.args)
  const [block, origin] = geometries()
  const disposed = [block, origin].map((geometry) => vi.spyOn(geometry, `dispose`))
  const args = arrow_args()
  expect(args).toHaveLength(6)
  const edge_meshes = () =>
    threlte_stub.nodes.flatMap(({ props: node }) =>
      node.is instanceof InstancedMesh ? [node.is] : [],
    )
  const [edges, tiles] = edge_meshes()
  expect(edges.geometry).toMatchObject({ parameters: { radialSegments: 48 } })
  expect(tiles.geometry).toBe(edges.geometry)
  // a trajectory frame's fresh but equal matrix rebuilds nothing
  props.matrix = structuredClone(cubic)
  props.tiling = [2, 1, 1]
  flushSync()
  expect(geometries()).toEqual([block, origin])
  expect(arrow_args().filter((arg, idx) => arg !== args[idx])).toEqual([])
  expect(disposed.map((spy) => spy.mock.calls.length)).toEqual([0, 0])
  props.tiling = [3, 1, 1]
  flushSync()
  const [new_block, same_origin] = geometries()
  new_block.computeBoundingBox()
  expect(new_block.boundingBox?.max.toArray()).toEqual([6, 2, 2])
  expect(same_origin).toBe(origin)
  expect(disposed.map((spy) => spy.mock.calls.length)).toEqual([1, 0])
  const dispose_block = vi.spyOn(new_block, `dispose`)
  props.tiling = [6, 6, 6]
  flushSync()
  const [cell, grid] = edge_meshes()
  expect(cell).toBe(edges)
  expect(grid.geometry).toMatchObject({ parameters: { radialSegments: 20 } })
  const dispose_grid = vi.spyOn(grid.geometry, `dispose`)
  await unmount(component)
  expect(dispose_grid).toHaveBeenCalledOnce()
  teardown = undefined
  expect(dispose_block).toHaveBeenCalledOnce()
  expect(disposed.map((spy) => spy.mock.calls.length)).toEqual([1, 1])
})

// Front faces must face out of the cell for either handedness: a left-handed matrix mirrored
// the box, so every triangle wound inward and only the far walls rendered
// oxfmt-ignore
test.each([
  [`right-handed`, cubic],
  [`left-handed`, [[0, 4, 0], [4, 0, 0], [0, 0, 4]]],
] as [string, Matrix3x3][])(`%s cell surface winds every face outward`, (_label, matrix) => {
  const props = $state({ matrix, show_cell_vectors: false })
  const component = mount(Lattice, { target: document.body, props })
  teardown = () => void unmount(component)
  flushSync()
  const box = threlte_stub.nodes.find((node) => node.tag === `Mesh`)
  const geometry = box?.props.geometry as BufferGeometry
  const positions = geometry.getAttribute(`position`)
  const index = geometry.getIndex()
  if (!index) throw new Error(`box geometry is indexed`)
  const vertex = (idx: number) => new Vector3().fromBufferAttribute(positions, index.getX(idx))
  for (let tri = 0; tri < index.count; tri += 3) {
    const [v_a, v_b, v_c] = [0, 1, 2].map((offset) => vertex(tri + offset))
    const normal = v_b.clone().sub(v_a).cross(v_c.clone().sub(v_a))
    // the geometry is centered on the origin, so a face's centroid points away from the inside
    expect(normal.dot(v_a.add(v_b).add(v_c))).toBeGreaterThan(0)
  }
})

test(`cell arrows keep slender proportions as the lattice changes size`, () => {
  const props = $state({ matrix: cubic })
  const component = mount(Lattice, { target: document.body, props })
  teardown = () => void unmount(component)
  for (const length of [2, 0.5, 20]) {
    // oxfmt-ignore
    props.matrix = [[length, 0, 0], [0, length, 0], [0, 0, length]]
    flushSync()
    const shafts = threlte_stub.nodes.filter((node) => node.tag === `CylinderGeometry`)
    const heads = threlte_stub.nodes.filter((node) => node.tag === `ConeGeometry`)
    expect(shafts).toHaveLength(3)
    expect(heads).toHaveLength(3)
    for (const [idx, shaft] of shafts.entries()) {
      const [shaft_radius, , shaft_length, shaft_sides] = shaft.props.args as number[]
      const [head_radius, head_length, head_sides] = heads[idx].props.args as number[]
      expect([shaft_sides, head_sides]).toEqual([48, 48])
      // On the 2 A test cell, the old 0.2 A head radius and 0.8 A head length dwarfed atoms.
      expect(shaft_radius).toBeLessThan(length * 0.01)
      expect(head_radius).toBeLessThan(length * 0.025)
      expect(head_length).toBe(length * 0.05)
      expect(shaft_length).toBeGreaterThan(head_length * 5)
    }
  }
})

test.each([
  [[1, 1, 1], false],
  [[2, 1, 1], true],
] as [Vec3, boolean][])(
  `symmetry overlays tile %j, explain oversized supercells, and recover (shared=%s)`,
  async (counts, shared) => {
    const supercell = diagonal_matrix(counts)
    const read_point = vi.fn((): Vec3 => [0, 0, 0])
    const element: SymmetryElement = {
      kind: `rotation`,
      order: 2,
      label: `2`,
      locus: `z-axis`,
      get point() {
        return read_point()
      },
      axis: [0, 0, 1],
      plane_normal: null,
      translation: null,
    }
    const elements: SymmetryElement[] = [
      element,
      {
        ...element,
        kind: `mirror`,
        point: [0.5, 0, 0],
        axis: [1, 0, 0],
        plane_normal: [1, 0, 0],
        locus: `plane-x`,
      },
      { ...element, kind: `inversion`, point: [0.5, 0.5, 0.5], axis: null, locus: `center` },
    ]
    const show_kinds: ShowSymmetryKinds = { rotation: true, mirror: true, inversion: true }
    const props = $state({
      elements,
      lattice: structuredClone(cubic),
      supercell,
      show_kinds,
      tiling_result: shared ? tile_symmetry_elements(elements, supercell) : undefined,
    })
    const update = () => {
      if (shared)
        props.tiling_result = tile_symmetry_elements(
          props.elements.filter((item) => props.show_kinds[item.kind]),
          props.supercell,
        )
      flushSync()
    }
    read_point.mockClear()
    const component = mount(SymmetryElements, { target: document.body, props })
    teardown = () => void unmount(component)
    flushSync()
    if (shared) expect(read_point).not.toHaveBeenCalled()
    const geometry = threlte_stub.nodes.find((node) => node.props.geometry)?.props
      .geometry as BufferGeometry
    // The stub records creation order; re-enabled planes mount after retained centers.
    const geometries = () =>
      threlte_stub.nodes
        .flatMap((node, idx) => {
          const { geometry: plane_geometry } = node.props
          if (!(plane_geometry instanceof BufferGeometry)) return []
          const color = threlte_stub.nodes[idx + 1]?.props.color
          const rank =
            node.tag === `LineSegments`
              ? 2
              : color === SYM_ELEM_COLORS.inversion
                ? 3
                : color === SYM_ELEM_COLORS.mirror || color === SYM_ELEM_COLORS.glide
                  ? 1
                  : 0
          return [{ geometry: plane_geometry, rank }]
        })
        .toSorted((left, right) => left.rank - right.rank)
        .map(({ geometry: item }) => item)
    const original = geometries()
    const disposed = original.map((item) => vi.spyOn(item, `dispose`))
    geometry.computeBoundingBox()
    expect(geometry.boundingBox?.max.z).toBe(4)
    props.lattice = structuredClone(cubic)
    props.supercell = structuredClone(supercell)
    props.elements = structuredClone($state.snapshot(props.elements))
    props.show_kinds = { ...props.show_kinds }
    update()
    expect(geometries().every((item, idx) => item === original[idx])).toBe(true)
    expect(disposed.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0])
    props.elements[1].point[0] = 0.25
    update()
    expect(geometries()[0]).toBe(original[0])
    expect(geometries()[3]).toBe(original[3])
    expect(disposed.map((spy) => spy.mock.calls.length)).toEqual([0, 1, 1, 0])
    const plane_disposed = geometries()
      .slice(1, 3)
      .map((item) => vi.spyOn(item, `dispose`))
    props.show_kinds.mirror = false
    update()
    expect(geometries()).toEqual([original[0], original[3]])
    expect(plane_disposed.map((spy) => spy.mock.calls.length)).toEqual([1, 1])
    props.show_kinds.mirror = true
    props.lattice[0][0] = 6
    update()
    expect(geometries().every((item, idx) => item !== original[idx])).toBe(true)
    expect(disposed.map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1, 1])
    const retained_axis = geometries()[0]
    props.elements[1].kind = `glide`
    props.elements[1].translation = [0, 1, 0]
    props.show_kinds.glide = true
    update()
    const glide = geometries()[1]
    const original_uvs = Array.from(glide.getAttribute(`uv`).array)
    const glide_disposed = vi.spyOn(glide, `dispose`)
    props.elements[1].translation = [0, 0, 1]
    update()
    expect(geometries()[0]).toBe(retained_axis)
    expect(Array.from(geometries()[1].getAttribute(`uv`).array)).not.toEqual(original_uvs)
    expect(glide_disposed).toHaveBeenCalledOnce()
    const retained_plane = geometries()[1]
    const center = geometries()[3]
    const center_disposed = vi.spyOn(center, `dispose`)
    const center_source = shared
      ? props.tiling_result?.elements.find((item) => item.kind === `inversion`)
      : props.elements[2]
    if (!center_source) throw new Error(`Missing inversion center`)
    // Mutate the shared result directly as well as the ordinary input: no replacement array.
    center_source.point[0] += 0.125
    flushSync()
    expect(geometries()[0]).toBe(retained_axis)
    expect(geometries()[1]).toBe(retained_plane)
    expect(geometries()[3]).not.toBe(center)
    expect(center_disposed).toHaveBeenCalledOnce()
    const axis_disposed = vi.spyOn(retained_axis, `dispose`)
    props.elements[0].order = 6
    update()
    expect(geometries()[0]).not.toBe(retained_axis)
    expect(geometries()[1]).toBe(retained_plane)
    expect(axis_disposed).toHaveBeenCalledOnce()
    expect(
      threlte_stub.nodes.find((node) => node.tag === `MeshStandardMaterial`)?.props.color,
    ).toBe(SYM_ELEM_COLORS.axis_by_order[6])
    const resized_disposed = geometries().map((item) => vi.spyOn(item, `dispose`))
    props.supercell = diagonal_matrix([4001, 1, 1])
    update()
    expect(document.querySelector(`[role="status"]`)?.textContent).toContain(
      `exceeds 4000 unique elements`,
    )
    expect(threlte_stub.nodes.filter((node) => node.props.geometry)).toHaveLength(0)
    expect(resized_disposed.map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1, 1])
    props.supercell = math.IDENTITY_3X3
    update()
    expect(document.querySelector(`[role="status"]`)).toBeNull()
    expect(geometries()).toHaveLength(4)
    const recovered_disposed = geometries().map((item) => vi.spyOn(item, `dispose`))
    const cylinder_indices = 48 * 4 * 3 // 2 side and 2 cap triangles per segment
    // Opposite vectors describe the same solid cylinder or dashed screw axis.
    for (const kind of [`rotation`, `screw`] as const) {
      props.elements = [1, -1].map((direction) => ({
        ...element,
        kind,
        order: 4,
        label: `4`,
        axis: [0, 0, direction] as Vec3,
      }))
      props.show_kinds = { [kind]: true }
      update()
      // An axis on a cell edge is drawn on all four lattice-equivalent vertical edges
      expect(geometries()[0].index?.count).toBe(
        4 * (kind === `screw` ? 11 : 1) * cylinder_indices,
      )
    }
    props.elements = [{ ...element, kind: `rotoinversion`, order: 4, label: `-4` }]
    props.show_kinds = { rotoinversion: true }
    props.supercell = diagonal_matrix([1, 1, 3])
    update()
    expect(recovered_disposed.map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1, 1])
    expect(geometries()).toHaveLength(1)
    // One cylinder per block edge and three octahedral centers (8 triangles each).
    expect(geometries()[0].index?.count).toBe(4 * cylinder_indices + 3 * 24)
    const positions = geometries()[0].getAttribute(`position`)
    const heights = Array.from({ length: positions.count }, (_unused, idx) =>
      positions.getZ(idx),
    )
    expect(heights).toEqual(expect.arrayContaining([0, 4, 8]))
    props.elements.push(
      { ...element, order: 4, label: `4` },
      { ...element, kind: `screw`, order: 4, label: `4_1` },
    )
    props.show_kinds = { rotoinversion: true, rotation: true, screw: true }
    update()
    // The coincident rotation reuses the solid cylinder; the screw retains its 34 dashes.
    expect(geometries()[0].index?.count).toBe(4 * 35 * cylinder_indices + 3 * 24)
    props.elements = [
      { ...props.elements[0], order: 3, label: `-3` },
      { ...props.elements[1], order: 6, label: `6` },
    ]
    update()
    // A higher-order axis hides sub-axis cylinders, but retains their center markers.
    expect(geometries().map((item) => item.index?.count)).toEqual([
      3 * 24,
      4 * cylinder_indices,
    ])
    const final_disposed = geometries().map((item) => vi.spyOn(item, `dispose`))
    await unmount(component)
    teardown = undefined
    expect(final_disposed.map((spy) => spy.mock.calls.length)).toEqual([1, 1])
  },
)

// Stacked translucent fills would darken: both tiled (1-10) copies clip to the same 2 quads
test(`draws each tiled plane once`, () => {
  const plane: SymmetryElement = {
    kind: `mirror`,
    order: 2,
    label: `m`,
    locus: `plane`,
    point: [0, 0, 0],
    axis: [1, -1, 0],
    plane_normal: [1, -1, 0],
    translation: null,
  }
  const show_kinds = { mirror: true }
  const supercell = diagonal_matrix([2, 1, 1])
  const props = { elements: [plane], lattice: cubic, supercell, show_kinds }
  const component = mount(SymmetryElements, { target: document.body, props })
  teardown = () => void unmount(component)
  flushSync()
  expect(vertex_counts(`Mesh`)).toEqual([4 * 3])
})

test(`draws and disposes one fill and outline per family across a 2x3x1 supercell`, async () => {
  const { props, component } = mount_planes([
    { hkl: [1, 0, 0] },
    { hkl: [1, 1, 1], offsets: [1.5] },
  ])
  // (100): two square faces = 2 × 2 triangles; (111) through the center: a hexagon = 4 triangles
  expect(vertex_counts(`Mesh`)).toEqual([12, 12])
  // 2 × 4 edges and 6 edges, two vertices each
  expect(vertex_counts(`LineSegments`)).toEqual([16, 12])
  const first_geometry = threlte_stub.nodes[0].props.geometry as BufferGeometry
  const dispose = vi.spyOn(first_geometry, `dispose`)
  props.planes = structuredClone($state.snapshot(props.planes))
  props.lattice = structuredClone(cubic)
  props.supercell = structuredClone(math.IDENTITY_3X3) // a fresh but equal matrix
  flushSync()
  expect(threlte_stub.nodes[0].props.geometry).toBe(first_geometry)
  props.planes[0].color = `red`
  props.planes[0].opacity = 0.7
  flushSync()
  expect(threlte_stub.nodes[0].props.geometry).toBe(first_geometry)
  expect(dispose).not.toHaveBeenCalled()
  expect(
    threlte_stub.nodes.find((node) => node.tag === `MeshStandardMaterial`)?.props,
  ).toMatchObject({ color: `red`, opacity: 0.7 })
  props.planes[0].offsets = []
  flushSync()
  expect(vertex_counts(`Mesh`)).toEqual([0, 12])
  expect(dispose).toHaveBeenCalledOnce()
  const empty_geometry = threlte_stub.nodes[0].props.geometry as BufferGeometry
  const empty_disposed = vi.spyOn(empty_geometry, `dispose`)
  delete props.planes[0].offsets
  flushSync()
  expect(vertex_counts(`Mesh`)).toEqual([12, 12])
  expect(empty_disposed).toHaveBeenCalledOnce()
  props.planes = []
  flushSync()
  expect(vertex_counts(`Mesh`)).toEqual([])
  props.planes = [{ hkl: [1, 0, 0] }]
  flushSync()
  expect(dispose).toHaveBeenCalledOnce()
  expect(vertex_counts(`Mesh`)).toEqual([12])

  // oxfmt-ignore
  props.supercell = [[2, 0, 0], [0, 3, 0], [0, 0, 1]]
  flushSync()
  // Three full block faces at x = 0, 4, 8, each spanning y = 0..12.
  expect(vertex_counts(`Mesh`)).toEqual([18])
  expect(vertex_counts(`LineSegments`)).toEqual([24])
  const geometry = threlte_stub.nodes.find((node) => node.tag === `Mesh`)?.props
    .geometry as BufferGeometry
  geometry.computeBoundingBox()
  expect(geometry.boundingBox?.min.toArray()).toEqual([0, 0, 0])
  expect(geometry.boundingBox?.max.toArray()).toEqual([8, 12, 4])
  const disposed_block = vi.spyOn(geometry, `dispose`)
  props.planes[0].offsets = [0.5]
  flushSync()
  expect(disposed_block).toHaveBeenCalledOnce()
  expect(vertex_counts(`Mesh`)).toEqual([6])
  props.planes[0].hkl[0] = 2
  props.lattice[1][1] = 5
  flushSync()
  const final_geometries = threlte_stub.nodes
    .filter((node) => node.props.geometry)
    .map((node) => node.props.geometry as BufferGeometry)
  final_geometries[0].computeBoundingBox()
  expect(final_geometries[0].boundingBox?.min.toArray()).toEqual([1, 0, 0])
  expect(final_geometries[0].boundingBox?.max.toArray()).toEqual([1, 15, 4])
  const final_disposed = final_geometries.map((item) => vi.spyOn(item, `dispose`))
  await unmount(component)
  teardown = undefined
  expect(final_disposed.map((spy) => spy.mock.calls.length)).toEqual([1, 1])
  expect(disposed_block).toHaveBeenCalledOnce()
})
