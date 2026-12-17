import {
  AtomInstances,
  atom_sphere_segments,
  raycast_atom_spheres,
  update_atom_coordinates,
  update_ordered_atom_positions,
} from '#lib/structure/atom-instances.ts'
import type { Vec3 } from '#lib/math.ts'
import { make_site } from '#lib/structure/site.ts'
import { radial_segments } from '#lib/scene/geometry.svelte.ts'
import { raycast_bond } from '#lib/structure/bond-mesh.ts'
import { write_bond_transform } from '#lib/structure/bond-rendering.ts'
import type { BondPair } from '#lib/structure/index.ts'
import type { StructureCutaway } from '#lib/structure/cutaway.ts'
import {
  cutaway_bounds,
  cutaway_contains,
  enable_cutaway_picking,
  StructureCutawayGroup,
} from '#lib/structure/cutaway.ts'
import type { Intersection } from 'three/webgpu'
import {
  DoubleSide,
  CylinderGeometry,
  Euler,
  OrthographicCamera,
  PerspectiveCamera,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  Mesh,
  Raycaster,
  SphereGeometry,
  Vector3,
  Vector2,
} from 'three/webgpu'
import { expect, test, vi } from 'vite-plus/test'
import { SphereInstances } from '#lib/scene/picking.ts'
import { make_rng } from '../numeric-helpers.ts'

// Rotated triclinic cell with a shifted origin
const cell = new Matrix4().set(8, 2, 1, 11, 0, 7, 2, -4, 0, 0, 9, 3, 0, 0, 0, 1)
const cell_point = (axis: StructureCutaway[`axis`], depth: number) =>
  new Vector3(0.5, 0.5, 0.5).setComponent(axis, depth).applyMatrix4(cell)
const make_cutaway = (
  mode: StructureCutaway[`mode`],
  axis: StructureCutaway[`axis`],
  thickness: number,
  cartesian_to_fractional = cell.clone().invert(),
): StructureCutaway => ({ mode, axis, position: 0.5, thickness, cartesian_to_fractional })
// Hit records without the object, which differs between the compared meshes
const strip_object = (hits: Intersection[]) => hits.map(({ object: _object, ...hit }) => hit)
// An invisible edit target picking analytic spheres, as BondEditTargets uses for atoms
const sphere_target = (position: Vec3, radius: number, hit_scale = 1) => {
  const target = new Mesh()
  target.raycast = (raycaster, hits) =>
    raycast_atom_spheres(target, [{ position, radius }], hit_scale, raycaster, hits)
  return target
}

// ...but keep their enlarged size for an atom the cutaway keeps (plane mode keeps z <= 0.5)
test.each([
  [`no cutaway`, undefined],
  [`a cutaway keeping the atom`, `plane`],
] as const)(`enlarged atom target is hit beside the drawn atom with %s`, (_label, mode) => {
  const group = new StructureCutawayGroup()
  const atom = sphere_target([0, 0, 0.3], 0.02, 1.15) // drawn radius 0.01, target 0.0115
  group.add(atom)
  group.set_cutaway(mode && make_cutaway(mode, 2, 0.25, new Matrix4()))
  const raycaster = new Raycaster(new Vector3(0.0108, 0, 0), new Vector3(0, 0, 1))
  expect(raycaster.intersectObject(atom)).toHaveLength(1)
})

test.each([
  [512, 48],
  [513, 20],
  [4096, 20],
  [4097, 8],
])(`%i drawn bonds pick the surface of a %i-sided cylinder`, (count, sides) => {
  const geometry = new CylinderGeometry(1, 1, 1, radial_segments(count))
  const target = new Mesh(geometry)
  new StructureCutawayGroup().add(target)
  const bond: BondPair = {
    pos_1: [0, -0.5, 0],
    pos_2: [0, 0.5, 0],
    site_idx_1: 0,
    site_idx_2: 1,
    bond_length: 1,
  }
  // Straight at a facet midpoint, the largest deviation from a true cylinder. The
  // unit-radius vertices are stored in float32, so allow one f32 epsilon in radius.
  const angle = Math.PI / sides
  const normal = new Vector3(Math.sin(angle), 0, Math.cos(angle))
  const ray = new Raycaster(normal.clone().multiplyScalar(2), normal.negate())
  const hits: Intersection[] = []
  raycast_bond(target, bond, 1, ray, hits)
  expect(Math.abs(hits[0].distance - (2 - Math.cos(angle)))).toBeLessThan(2 ** -23)
})

test.each([1, 2, 3] as const)(
  `enlarged edit targets cannot pick fully clipped atoms or order-%i bonds`,
  (bond_order) => {
    const group = new StructureCutawayGroup()
    const cutaway = make_cutaway(`plane`, 2, 0.25, new Matrix4())
    const raycaster = new Raycaster(new Vector3(0, 0, 0), new Vector3(0, 0, 1))
    const atom = sphere_target([0, 0, 0.5105], 0.02, 1.15)
    group.add(atom)
    group.set_cutaway(cutaway)
    expect(raycaster.intersectObject(atom)).toEqual([])
    group.set_cutaway(undefined)
    expect(raycaster.intersectObject(atom).length).toBeGreaterThan(0)
    const bond: BondPair = {
      pos_1: [-0.2, 0, 0.53],
      pos_2: [0.2, 0, 0.53],
      site_idx_1: 0,
      site_idx_2: 1,
      bond_length: 0.4,
      bond_order,
    }
    const geometry = new CylinderGeometry(1, 1, 1, radial_segments(1))
    const target = new Mesh(geometry, new MeshBasicMaterial())
    const matrix = new Float32Array(16)
    const place_bond = (radius: number) => {
      write_bond_transform(matrix, 0, bond.pos_1, bond.pos_2, radius)
      target.matrix.fromArray(matrix)
    }
    place_bond(0.05)
    target.matrixAutoUpdate = false
    group.add(target)
    // The expanded cylinder overlaps the retained half-space even though every actual
    // cylinder, including triple-bond offsets, lies beyond the clipping plane.
    group.set_cutaway(cutaway)
    group.updateMatrixWorld(true)
    expect(raycaster.intersectObject(target).length).toBeGreaterThan(0)
    enable_cutaway_picking(target, (ray, hits) => raycast_bond(target, bond, 0.01, ray, hits))
    expect(raycaster.intersectObject(target)).toEqual([])
    group.set_cutaway(undefined)
    expect(raycaster.intersectObject(target).length).toBeGreaterThan(0)
    group.set_cutaway({ ...cutaway, position: 0.6 })
    expect(raycaster.intersectObject(target).length).toBeGreaterThan(0)
    // From the discarded side, the expanded target surface is clipped but the actual
    // cylinders remain visible. Picking must return their surface distances, not the shell.
    bond.pos_1[2] = 0.47
    bond.pos_2[2] = 0.47
    place_bond(0.05)
    raycaster.set(new Vector3(0, 0, 1), new Vector3(0, 0, -1))
    group.set_cutaway(cutaway)
    const visible_hits = raycaster.intersectObject(target)
    expect(visible_hits.length).toBeGreaterThan(0)
    const nearest_surface = [0.48, 0.4855, 0.4935][bond_order - 1]
    // Placement buffers use f32; keep the surface-distance error below one f32 epsilon.
    expect(Math.abs(visible_hits[0].distance - (1 - nearest_surface))).toBeLessThan(1e-7)
    expect(visible_hits.every((hit) => hit.object === target)).toBe(true)
    // The target shell is not a conservative hit test: its front can be behind the
    // camera/near plane, and outer multiple-bond cylinders can extend beyond it.
    for (const transformed of [false, true]) {
      if (transformed) {
        group.rotation.set(0.3, -0.4, 0.7)
        group.scale.set(1.2, 0.8, 1.1)
        group.position.set(-7, 5, 2)
      }
      for (const [origin, direction, near, radius] of [
        [[0, 0, 1], [0, 0, -1], 0.5, 0.05],
        [[0, 0, 0.5], [0, 0, -1], 0, 0.05],
        [[0, 1, [0.47, 0.484, 0.49][bond_order - 1]], [0, -1, 0], 0, 0.0125],
      ] as const) {
        place_bond(radius)
        group.updateMatrixWorld(true)
        const world_origin = new Vector3(...origin).applyMatrix4(group.matrixWorld)
        const local_direction = new Vector3(...direction)
        raycaster.set(
          world_origin,
          local_direction.clone().transformDirection(group.matrixWorld),
        )
        raycaster.near = new Vector3(...origin)
          .addScaledVector(local_direction, near)
          .applyMatrix4(group.matrixWorld)
          .distanceTo(world_origin)
        const expected: Intersection[] = []
        raycast_bond(target, bond, 0.01, raycaster, expected)
        expected.sort((left, right) => left.distance - right.distance)
        expect(expected.length).toBeGreaterThan(0)
        const actual = raycaster.intersectObject(target)
        expect(actual.map(({ distance }) => distance)).toEqual(
          expected.map(({ distance }) => distance),
        )
        expect(actual.every((hit) => hit.object === target)).toBe(true)
      }
    }
  },
)

test.each(
  ([`orthographic`, `perspective`] as const).flatMap((projection) =>
    ([0, 1, 2] as const).map((axis) => [projection, axis] as const),
  ),
)(
  `%s cutaway axis %i preserves atom buffers and rejects hidden surface hits in a rotated triclinic cell`,
  (projection, axis) => {
    const cutaway = make_cutaway(`slab`, axis, 0.3)
    const geometry = new SphereGeometry(0.5, 20, 20)
    const material = new MeshBasicMaterial({ side: DoubleSide })
    const atoms = [0.15, 0.5, 0.85].map((depth) => ({
      position: cell_point(axis, depth).toArray(),
      radius: 0.7,
    }))
    const mesh = new AtomInstances(geometry, material, atoms.length)
    mesh.update_atoms(atoms)
    const original_buffer = mesh.positions.array.slice()
    const original_version = mesh.positions.version
    const group = new StructureCutawayGroup()
    group.add(mesh)
    group.rotation.set(0.3, -0.4, 0.7)
    group.position.set(-7, 5, 2)
    group.scale.set(1.2, 0.8, 1.1)
    group.set_cutaway(cutaway)
    group.updateMatrixWorld(true)
    const world_point = (depth: number) =>
      cell_point(axis, depth).applyMatrix4(group.matrixWorld)
    const camera =
      projection === `orthographic`
        ? new OrthographicCamera(-5, 5, 5, -5, 0.1, 100)
        : new PerspectiveCamera(50, 1, 0.1, 100)
    camera.position.copy(world_point(2))
    camera.lookAt(world_point(0.5))
    camera.updateMatrixWorld(true)
    const raycaster = new Raycaster()
    raycaster.setFromCamera(new Vector2(), camera)
    const hits = () => raycaster.intersectObject(mesh)
    const triangles = vi.spyOn(Mesh.prototype, `raycast`)
    const middle_hits = hits()
    const triangle_calls = triangles.mock.calls.length
    triangles.mockRestore()
    expect(middle_hits.length).toBeGreaterThan(0)
    expect(new Set(middle_hits.map(({ instanceId }) => instanceId))).toEqual(new Set([1]))
    expect(triangle_calls).toBe(1)
    raycaster.far = middle_hits[0].distance - 0.01
    expect(hits()).toEqual([])
    raycaster.far = 100
    raycaster.near = middle_hits.at(-1)?.distance ?? 0
    raycaster.near += 0.01
    expect(hits()).toEqual([])
    raycaster.near = 0
    const hit_ids = () => new Set(hits().map(({ instanceId }) => instanceId))
    for (const [position, expected_idx] of [
      [0.15, 0],
      [0.85, 2],
    ] as const) {
      cutaway.position = position
      group.set_cutaway(cutaway)
      expect(hit_ids()).toEqual(new Set([expected_idx]))
    }
    group.set_cutaway(undefined)
    expect(hit_ids()).toEqual(new Set([0, 1, 2]))
    expect(mesh.positions.array).toEqual(original_buffer)
    expect(mesh.positions.version).toBe(original_version)
    expect(mesh.count).toBe(3)
    // Native mesh targets and partial-occupancy analytic spheres share clipping behavior.
    const native = new Mesh(geometry, material)
    native.position.fromArray(atoms[2].position)
    enable_cutaway_picking(native)
    for (const target of [native, sphere_target(atoms[2].position, 1)]) {
      group.add(target)
      group.set_cutaway({ ...cutaway, mode: `plane`, position: 0.5 })
      expect(raycaster.intersectObject(target)).toEqual([])
      group.set_cutaway(undefined)
      expect(raycaster.intersectObject(target).length).toBeGreaterThan(0)
    }
    mesh.dispose()
  },
)

test.each([0, 1, 2] as const)(
  `cutaway axis %i retains the requested fractional interval including a shifted cell origin`,
  (axis) => {
    const cutaway = make_cutaway(`slab`, axis, 0.2)
    expect(cutaway_bounds(cutaway)).toEqual([0.4, 0.6])
    for (const [mode, coordinate, visible] of [
      [`slab`, 0.1, false],
      [`slab`, 0.41, true],
      [`slab`, 0.59, true],
      [`slab`, 0.9, false],
      [`plane`, -0.1, true],
      [`off`, -0.1, true],
      [undefined, -0.1, true],
    ] as const) {
      const settings = mode === undefined ? undefined : { ...cutaway, mode }
      const position = cell_point(axis, coordinate).toArray()
      expect(cutaway_contains(settings, position), `${mode} at ${coordinate}`).toBe(visible)
    }
  },
)

test(`coordinate-only frames reuse atom records, but appearance topology changes rebuild them`, () => {
  const sites = [
    make_site(`Si`, [0, 0, 0], [0, 0, 0], `Si0`),
    make_site(`Si`, [0.5, 0, 0], [1, 0, 0], `Si1`),
  ]
  const atoms = sites.map((site, site_idx) => ({
    site_idx,
    element: site.species[0].element,
    species: site.species,
    occupancy: 1,
    position: site.xyz,
    radius: 0.7,
    color: `blue`,
    is_image_atom: false,
  }))
  const moved = sites.map((site) => ({ ...site, xyz: [site.xyz[0] + 0.25, 0, 0] as Vec3 }))
  const updated = update_ordered_atom_positions(atoms, moved)
  expect(updated).not.toBe(atoms)
  expect(updated?.[0]).toBe(atoms[0])
  // oxfmt-ignore
  expect(updated?.map(({ position }) => position)).toEqual([[0.25, 0, 0], [1.25, 0, 0]])
  expect(sites[0].xyz).toEqual([0, 0, 0])
  expect(atoms[0].position).not.toBe(moved[0].xyz)
  const [first, last] = moved
  for (const changed of [
    { ...last, species: [{ element: `C` as const, occu: 1 }] },
    { ...last, species: [{ ...last.species[0], occu: 0.5 }] },
    { ...last, provenance: { image_of: 1 } },
    { ...last, provenance: { completion: true } },
  ]) {
    expect(
      update_ordered_atom_positions(atoms, [{ ...first, xyz: [9, 0, 0] }, changed]),
    ).toBeNull()
    // Rejecting a later slot cannot partially update earlier render records.
    expect(atoms[0].position).toEqual([0.25, 0, 0])
  }
  expect(update_ordered_atom_positions(atoms, moved.slice(0, 1))).toBeNull()
  moved[0].species[0].element = `C`
  expect(update_ordered_atom_positions(atoms, moved)).toBeNull()
  moved[0].species[0].element = `Si`
  const partial_site = { ...last, species: [{ ...last.species[0], occu: 0.5 }] }
  const partial_atom = { ...atoms[1], species: partial_site.species, occupancy: 0.5 }
  partial_site.species[0].occu = 1
  expect(
    update_ordered_atom_positions(
      [atoms[0], partial_atom],
      [{ ...first, xyz: [9, 0, 0] }, partial_site],
    ),
  ).toBeNull()
  expect(atoms[0].position).toEqual([0.25, 0, 0])
  // Mixed-valence species of the atom's element draw one full sphere, so they keep the path,
  // also when their occupancies sum to 0.9999999999999999 (0.7 + 0.2 + 0.1)
  const mixed_valence = [0.7, 0.2, 0.1].map((occu, idx) => ({
    element: `Si` as const,
    occu,
    oxidation_state: idx + 2,
  }))
  expect(
    update_ordered_atom_positions(atoms, [first, { ...last, species: mixed_valence }]),
  ).not.toBeNull()
  const coordinates = Float64Array.of(1e12 + 0.25, -0, 1e-12, 99, -1e12 - 0.5, 2, -3, 99)
  const original_coordinates = coordinates.slice()
  const previous_positions = atoms.map(({ position }) => position)
  const numeric_updated = update_atom_coordinates(atoms, coordinates, 4)
  expect(numeric_updated).not.toBe(atoms)
  for (const [idx, atom] of numeric_updated.entries()) {
    expect(atom).toBe(atoms[idx])
    expect(atom.position).toBe(previous_positions[idx])
    expect(atom.position).toEqual(Array.from(coordinates.slice(idx * 4, idx * 4 + 3)))
  }
  expect(coordinates).toEqual(original_coordinates)
})

test.each([8, 15, 20])(
  `atom buffers and picking match native instancing at %i segments`,
  (segments) => {
    const geometry = new SphereGeometry(0.5, segments, segments)
    const material = new MeshBasicMaterial({ side: DoubleSide })
    const atoms = Array.from({ length: 120 }, (_unused, idx) => ({
      position: [
        (idx % 6) * 2.3,
        (Math.floor(idx / 6) % 5) * 2.7,
        Math.floor(idx / 30) * 3.1,
      ] as Vec3,
      radius: 0.7 + (idx % 3) * 0.3,
    }))
    const actual = new AtomInstances(geometry, material, atoms.length)
    const native = new InstancedMesh(geometry, material, atoms.length)
    const matrix = new Matrix4()
    for (const count of [120, 41, 0, 120]) {
      actual.update_atoms(atoms.slice(0, count))
      native.count = count
      for (let idx = 0; idx < count; idx++) {
        const { position, radius } = atoms[idx]
        native.setMatrixAt(
          idx,
          matrix.makeScale(radius, radius, radius).setPosition(...position),
        )
      }
      expect(`instanceMatrix` in actual).toBe(false)
      expect(actual.positions.array.byteLength).toBe(
        native.instanceMatrix.array.byteLength / 4,
      )
      for (let idx = 0; idx < count; idx++) {
        actual.getMatrixAt(idx, matrix)
        expect(matrix.elements).toEqual(
          Array.from(native.instanceMatrix.array.slice(idx * 16, (idx + 1) * 16)),
        )
      }
      native.computeBoundingSphere()
      for (const scale of [
        [1, 1, 1],
        [0.5, 2, 1.5],
      ] as Vec3[]) {
        for (const mesh of [actual, native]) {
          mesh.scale.set(...scale)
          mesh.rotation.set(0.2, 0.7, -0.3)
          mesh.position.set(-4, 3, 5)
          mesh.updateMatrixWorld(true)
        }
        for (let ray_idx = 0; ray_idx < 40; ray_idx++) {
          const target = new Vector3(...atoms[ray_idx * 3].position).applyMatrix4(
            native.matrixWorld,
          )
          const origin = target
            .clone()
            .add(new Vector3(ray_idx % 2 ? 0 : 0.2, 0.1, ray_idx % 4 ? 40 : 0))
          const ray = new Raycaster(
            origin,
            target.clone().sub(origin).normalize(),
            ray_idx % 3 ? 0 : 1,
            ray_idx % 5 ? Infinity : 10,
          )
          const reference: Intersection[] = [],
            optimized: Intersection[] = []
          native.raycast(ray, reference)
          actual.raycast(ray, optimized)
          expect(strip_object(optimized)).toEqual(strip_object(reference))
        }
      }
    }
    // Tessellation/geometry edits must update bounds without rewriting atom transforms.
    const uploaded = actual.positions.array.slice()
    const translated = geometry.clone().translate(0.2, -0.3, 0.1)
    actual.set_geometry(translated)
    const bounds = actual.boundingSphere?.clone()
    expect(actual.positions.array).toEqual(uploaded)
    actual.update_atoms(atoms)
    expect(actual.boundingSphere).toEqual(bounds)
    actual.dispose()
  },
)

test.each([
  [1, 300, 8],
  [2, 2000, 16],
  [3, 50, 20],
])(
  `SphereInstances picks like native instancing on random clouds (seed %i, %i points)`,
  (seed, n_points, segments) => {
    const rng = make_rng(seed)
    const geometry = new SphereGeometry(1, segments, segments)
    const material = new MeshBasicMaterial()
    const [fast, native] = [SphereInstances, InstancedMesh].map(
      (Kind) => new Kind(geometry, material, n_points),
    )
    const matrix = new Matrix4()
    for (let idx = 0; idx < n_points; idx++) {
      const radius = 0.05 + 0.4 * rng()
      matrix
        .makeScale(radius, radius, radius)
        .setPosition(rng() * 8 - 4, rng() * 8 - 4, rng() * 8 - 4)
      for (const mesh of [fast, native]) mesh.setMatrixAt(idx, matrix)
    }
    for (const mesh of [fast, native]) {
      mesh.rotation.set(0.3, -0.5, 0.1)
      mesh.position.set(1, -2, 0.5)
      mesh.updateMatrixWorld(true)
    }
    let n_hit_rays = 0
    for (let ray_idx = 0; ray_idx < 60; ray_idx++) {
      const origin = new Vector3(rng() * 2 - 1, rng() * 2 - 1, 20)
      const target = new Vector3(rng() * 8 - 4, rng() * 8 - 4, rng() * 8 - 4).applyMatrix4(
        native.matrixWorld,
      )
      const raycaster = new Raycaster(origin, target.sub(origin).normalize())
      const [actual, expected] = [fast, native].map((mesh) => raycaster.intersectObject(mesh))
      expect(strip_object(actual)).toEqual(strip_object(expected))
      expect(actual[0]?.instanceId).toBe(expected[0]?.instanceId)
      if (expected.length) n_hit_rays++
    }
    expect(n_hit_rays).toBeGreaterThan(5) // the rays exercise real hits, not just misses
  },
)

test.each([6.562, 14.659, 25.996])(
  `projected sphere silhouette stays within half a pixel at radius %s`,
  (radius_px) => {
    const segments = atom_sphere_segments(radius_px, 64)
    const geometry = new SphereGeometry(radius_px, segments, segments)
    const camera = new OrthographicCamera(
      -radius_px,
      radius_px,
      radius_px,
      -radius_px,
      -100,
      100,
    )
    const rotation = new Matrix4()
    const point = new Vector3()
    for (let yaw_idx = 0; yaw_idx < 32; yaw_idx++) {
      rotation.makeRotationFromEuler(new Euler(0, (yaw_idx * Math.PI) / 64, Math.PI / 32))
      let edge = -Infinity
      for (let idx = 0; idx < geometry.attributes.position.count; idx++) {
        point
          .fromBufferAttribute(geometry.attributes.position, idx)
          .applyMatrix4(rotation)
          .project(camera)
        edge = Math.max(edge, point.x * radius_px)
      }
      expect(radius_px - edge).toBeLessThanOrEqual(0.5)
    }
  },
)

test(`invisible sphere targets remain pickable exactly at a rotated pole`, () => {
  const mesh = sphere_target([0, 0, 0], 1)
  mesh.visible = false
  mesh.rotation.x = -Math.PI / 2
  mesh.scale.setScalar(2.5)
  // OrbitControls represents an equatorial camera using cos(pi/2), not exact zero.
  const origin = new Vector3(0, Math.cos(Math.PI / 2) * 8, 8)
  const ray = new Raycaster(origin, origin.clone().normalize().negate())
  // No render or world-matrix update: picking must use the latest transform itself.
  const [hit] = ray.intersectObject(mesh)
  expect(hit?.distance).toBe(6.75)
  if (!hit) throw new Error(`Missing sphere hit`)
  const expected = origin.clone().multiplyScalar(1.25 / 8)
  // Eight f64 ulps cover the inverse/forward matrix transforms at this coordinate scale.
  expect(hit.point.distanceTo(expected)).toBeLessThanOrEqual(8 * Number.EPSILON)
  ray.far = 6
  expect(ray.intersectObject(mesh)).toEqual([])
  ray.far = Infinity
  ray.near = 7
  expect(ray.intersectObject(mesh)).toEqual([])
})
