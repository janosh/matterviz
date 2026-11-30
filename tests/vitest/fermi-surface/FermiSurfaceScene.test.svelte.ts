// Mounts FermiSurfaceScene against the recording Threlte stub: the materials handed to the
// meshes must survive an opacity-slider tick (they are shared per surface and recompiled on
// rebuild) and a surface whose geometry cannot be built must not get a mesh.
import FermiSurfaceScene from '#lib/fermi-surface/FermiSurfaceScene.svelte'
import FermiSurface from '#lib/fermi-surface/FermiSurface.svelte'
import type { FermiHover, FermiIsosurface } from '#lib/fermi-surface/types.ts'
import { type ComponentProps, flushSync, mount, unmount } from 'svelte'
import {
  type BufferGeometry,
  DoubleSide,
  type InstancedMesh,
  type MeshStandardMaterial,
  Vector3,
} from 'three/webgpu'
import { centered_cell_edges } from '#lib/fermi-surface/compute.ts'
import { sheet_color } from '#lib/fermi-surface/constants.ts'
import { brighten_hex } from '#lib/scene/index.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import { afterEach, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  hover_highlight,
  scene_pin_driver,
  threlte_stub,
  touch_tap,
} from '../isosurface/threlte-stub.ts'
import { mount_with_keys } from '../scene/mount.ts'
import { bind_props, doc_query, pin_cycle } from '../setup.ts'
import { make_fermi_surface } from '../test-fixtures.ts'

const invalidate = vi.hoisted(() => vi.fn())
vi.mock(`@threlte/core`, async (original) =>
  (await import(`../isosurface/threlte-stub.ts`)).mock_threlte_core(original, invalidate),
)
// OrbitControls is a Threlte component; interactivity() registers pointer plugins on a renderer,
// so it is replaced by a recording `enabled` switch that also records the hit filter
const hover_enabled = vi.hoisted(() => ({ set: vi.fn() }))
const interactivity = vi.hoisted(() =>
  vi.fn((_options?: unknown) => ({ enabled: hover_enabled })),
)
vi.mock(`@threlte/extras`, async () =>
  (await import(`../isosurface/threlte-stub.ts`)).mock_threlte_extras(interactivity),
)

// a viewer's camera always draws the gizmo, which needs a real Threlte parent
vi.mock(`#lib/scene/Gizmo.svelte`, () => ({ default: () => ({}) }))

let teardown: (() => void) | undefined
afterEach(() => {
  teardown?.()
  teardown = undefined
  threlte_stub.reset()
  vi.clearAllMocks()
})

// One triangle per surface; `empty` has no vertices, so build_isosurface_geometry returns null
const sheet = (band_index: number, n_vertices = 3): FermiIsosurface => ({
  positions: new Float32Array(
    Array.from({ length: n_vertices * 3 }, (_, idx) => (idx % 3 === 0 ? band_index : idx)),
  ),
  normals: new Float32Array(
    Array.from({ length: n_vertices * 3 }, (_, idx) => Number(idx % 3 === 2)),
  ),
  indices: new Uint32Array(n_vertices >= 3 ? [0, 1, 2] : []),
  band_index,
  spin: null,
})
const fermi_data = make_fermi_surface([sheet(0), sheet(1, 0), sheet(2)])

const mount_scene = (props: ComponentProps<typeof FermiSurfaceScene>) => {
  const { keys, mounted } = mount_with_keys(
    FermiSurfaceScene,
    bind_props(
      { fermi_data, tile_bz: false, show_bz: false, show_vectors: false, gizmo: false },
      props,
    ),
  )
  teardown = () => void unmount(mounted)
  flushSync()
  return keys
}

// Materials of the sheet meshes in mount order (surface-major), colour passes only unless
// `depth` asks for the depth-only pre-pass meshes of translucent sheets
const mesh_materials = (depth = false) =>
  threlte_stub.nodes
    .filter(({ tag }) => tag === `Mesh`)
    .map(({ props }) => props.material as MeshStandardMaterial)
    .filter((material) => material.colorWrite !== depth)

test(`opacity ticks and re-extracted sheets reuse the materials; crossing opaque rebuilds them`, () => {
  const props = $state<ComponentProps<typeof FermiSurfaceScene>>({
    surface_opacity: 0.6,
    fermi_data,
    representation: `solid`,
  })
  mount_scene(props)

  // One double-sided mesh per renderable surface (the empty sheet gets none)
  const transparent = mesh_materials()
  expect(transparent).toHaveLength(2)
  expect(new Set(transparent).size).toBe(2)
  for (const material of transparent) {
    expect(material.side).toBe(DoubleSide)
    // depth writes stay on: they hide an outer sheet behind an inner one instead of blending it
    expect(material).toMatchObject({ transparent: true, opacity: 0.6, depthWrite: true })
    expect(material.polygonOffset).toBe(true)
    expect(Number.isInteger(material.polygonOffsetUnits)).toBe(true) // WebGPU truncates the bias
  }
  // Coincident sheets (spin-up/-down copies of one band) must not z-fight: each surface sits at
  // its own depth bias with a shared slope factor so genuinely different sheets keep their
  // order at grazing angles
  const [sheet_0, sheet_1] = transparent
  expect(sheet_1.polygonOffsetUnits - sheet_0.polygonOffsetUnits).toBeGreaterThanOrEqual(4)
  expect(sheet_0.polygonOffsetFactor).toBe(sheet_1.polygonOffsetFactor)
  // Triangles draw in marching-cubes order, so without a depth pre-pass a sheet's far layer
  // shows through its near one in stripes along the grid slabs. Each translucent sheet gets a
  // depth-only twin drawn just before it, biased between its own colour pass and the next sheet's
  const depth_passes = mesh_materials(true)
  expect(depth_passes).toHaveLength(2)
  for (const depth_pass of depth_passes) {
    // one depth draw, not three's back-then-front split of a translucent DoubleSide material
    expect(depth_pass).toMatchObject({
      colorWrite: false,
      transparent: true,
      depthWrite: true,
      side: DoubleSide,
      forceSinglePass: true,
    })
  }
  const units = [sheet_0, depth_passes[0], sheet_1, depth_passes[1]].map(
    ({ polygonOffsetUnits }) => polygonOffsetUnits,
  )
  expect(units).toEqual(units.toSorted((unit_a, unit_b) => unit_a - unit_b))
  expect(new Set(units).size).toBe(4)
  const dispose_spies = transparent.map((material) => vi.spyOn(material, `dispose`))
  const depth_dispose_spies = depth_passes.map((material) => vi.spyOn(material, `dispose`))

  invalidate.mockClear()
  props.surface_opacity = 0.7
  flushSync()
  // Same instances, written in place
  expect(mesh_materials()).toEqual(transparent)
  expect(transparent.map((material) => material.opacity)).toEqual([0.7, 0.7])
  expect(invalidate).toHaveBeenCalled() // on-demand renderer repaints the new uniform
  for (const spy of dispose_spies) expect(spy).not.toHaveBeenCalled()

  // A re-extraction (new fermi_data, same bands, e.g. every frame of a band-plot hover) keeps
  // the materials (each new one costs a node-builder pass); another band in a slot gets its
  // own colour, so a new material, and the one no sheet uses any more is disposed
  props.fermi_data = make_fermi_surface([sheet(0), sheet(1, 0), sheet(2)])
  flushSync()
  expect(mesh_materials()).toEqual(transparent) // material uuids differ, so same instances
  props.fermi_data = make_fermi_surface([sheet(0), sheet(1, 0), sheet(3)])
  flushSync()
  const [kept, replaced] = mesh_materials()
  expect(kept).toBe(transparent[0])
  expect(replaced).not.toBe(transparent[1])
  expect(dispose_spies.map((spy) => spy.mock.calls.length)).toEqual([0, 1])
  // depth passes are per slot, not per colour, so a recoloured slot keeps its own
  expect(mesh_materials(true)).toEqual(depth_passes)

  // Fully opaque rebuilds fresh (non-transparent) materials
  props.surface_opacity = 1
  flushSync()
  const opaque = mesh_materials()
  expect(opaque).toHaveLength(2)
  for (const material of opaque) {
    expect([...transparent, replaced]).not.toContain(material)
    expect(material).toMatchObject({ transparent: false, opacity: 1, depthWrite: true })
  }
  expect(mesh_materials(true)).toEqual([]) // opaque sheets need no depth pre-pass
  for (const spy of depth_dispose_spies) expect(spy).toHaveBeenCalledOnce()
  for (const spy of dispose_spies) expect(spy).toHaveBeenCalledTimes(1)
  // a wireframe swap rebuilds them too, and unmounting disposes the materials still in use
  props.representation = `wireframe`
  flushSync()
  const wireframe = mesh_materials()
  expect(wireframe.filter((mat) => opaque.includes(mat) || !mat.wireframe)).toEqual([])
  const in_use_spies = wireframe.map((material) => vi.spyOn(material, `dispose`))
  teardown?.()
  teardown = undefined
  for (const spy of in_use_spies) expect(spy).toHaveBeenCalledOnce()
})

// a band plot hiding a spin channel (ElectronicStructure) hides that channel's sheets too
test.each([
  [undefined, undefined, 3],
  [undefined, [`down`], 1],
  [[0], [`up`], 1],
  [[1], [`down`], 0],
] as const)(`bands %j and spins %j show %i sheets`, (bands, spins, n_shown) => {
  const spin_sheets = [
    { ...sheet(0), spin: `up` },
    { ...sheet(0), spin: `down` },
    { ...sheet(1), spin: `up` },
  ] as const
  mount_scene({
    fermi_data: make_fermi_surface([...spin_sheets]),
    selected_bands: bands && [...bands],
    selected_spins: spins && [...spins],
  })
  expect(mesh_materials()).toHaveLength(n_shown)
})

// lattice_point_group_matrices memoized into a module-level SvelteMap inside the `symmetry_ops`
// $derived, which Svelte 5 rejects. Must stay the only tiled mount here: a warm cache hides it.
test(`tiling the BZ mounts one mesh set per point-group operation`, () => {
  mount_scene({ tile_bz: true })
  // cubic (identity) k_lattice: 48 Oh operations × 2 renderable surfaces
  expect(mesh_materials()).toHaveLength(48 * 2)
})

// A drag or wheel zoom used to keep raycasting the sheets on every pointermove, and the tooltip
// popping in and out under the cursor flickered over the surface
test(`orbiting disables hover raycasts and drops the tooltip until the gesture ends`, () => {
  // only nullness of the tooltip is asserted, so a stub stands in for the full hover record
  const props = $state({
    hovered: { mark: `sheet`, data: { band_index: 0 } } as FermiHover | null,
  })
  mount_scene(props)

  const orbit = threlte_stub.nodes.find(({ tag }) => tag === `OrbitControls`)
  if (!orbit) throw new Error(`OrbitControls not mounted`)
  const { onstart, onchange, onend } = orbit.props as Record<string, () => void>
  hover_enabled.set.mockClear()

  onstart()
  // raycasts switch off once the camera moves, so the press that started the orbit still hits
  expect(hover_enabled.set).not.toHaveBeenCalled()
  onchange()
  flushSync()
  expect(hover_enabled.set).toHaveBeenLastCalledWith(false)
  expect(props.hovered).toBeNull()

  onend()
  expect(hover_enabled.set).toHaveBeenLastCalledWith(true)
  expect(hover_enabled.set).toHaveBeenCalledTimes(2)
})

// Threlte hands a pointer event to every sheet under the cursor, nearest first: without the
// filter the outer sheet behind an inner one overwrote the tooltip, and a clipped-off sheet
// (raycasts ignore clipping) could win the pick
test(`hover picks the front-most sheet that survives the clip plane`, () => {
  const props = $state({ clip_enabled: false, clip_axis: `z` as const, clip_position: 0 })
  mount_scene(props)
  type Hit = { point: Vector3; object: { userData: Record<string, unknown> } }
  const { filter } = interactivity.mock.calls[0][0] as { filter: (hits: Hit[]) => unknown[] }
  const hit = (z_coord: number, userData = {}) => ({
    point: new Vector3(0, 0, z_coord),
    object: { userData },
  })
  const [inner, outer] = [hit(-1), hit(1)]
  expect(filter([inner, outer])).toStrictEqual([inner])
  // a k-path drawn through the zone wins over a sheet in front of it
  const path = hit(0.5, { pick_rank: 2 })
  expect(filter([inner, path, outer])).toStrictEqual([path])
  props.clip_enabled = true // keeps z >= 0
  flushSync()
  expect(filter([inner, outer])).toStrictEqual([outer])
})

// Inner sheets draw first whatever their index (here the outer one comes first), each depth
// pre-pass half a step before its own colour pass so it lands before every symmetry copy's colour
test(`depth pre-passes draw right before their sheet, inner sheets first`, () => {
  mount_scene({ fermi_data: make_fermi_surface([sheet(2), sheet(0)]), surface_opacity: 0.5 })
  const orders = threlte_stub.nodes
    .filter(({ tag }) => tag === `Mesh`)
    .map(({ props: mesh_props }) => [
      (mesh_props.material as MeshStandardMaterial).colorWrite,
      mesh_props.renderOrder,
    ])
  expect(orders).toEqual([
    [false, 0.5],
    [true, 1],
    [false, -0.5],
    [true, 0],
  ])
})

// Property mode colours each sheet by the selected named property (the first when none is
// named); a sheet without it keeps its flat colour, and the tooltip carries every property at
// the hit vertex. The hovered sheet's highlight shows in flat colour modes only.
test(`colours by the selected property and reports all properties on hover`, () => {
  const f32 = (values: number[]) => Float32Array.from(values)
  const data = make_fermi_surface([
    { ...sheet(0), properties: { λ: f32([0, 0.5, 1]), Δ: f32([1, 2, NaN]) } },
    { ...sheet(2), properties: { λ: f32([0.2, 0.2, 0.2]) } },
  ])
  const props = $state<ComponentProps<typeof FermiSurfaceScene>>({
    fermi_data: data,
    color_property: `property`,
    color_scale: `interpolateViridis`,
    property_name: undefined,
    hovered: null,
  })
  const keys = mount_scene(props)
  const vertex_colors = () => mesh_materials().map((material) => material.vertexColors)
  expect(vertex_colors()).toEqual([true, true]) // first property λ: both sheets have it
  // equal colouring still needs a material per sheet: the depth bias differs
  const [mat_0, mat_1] = mesh_materials()
  expect(mat_0).not.toBe(mat_1)
  expect(mat_0.polygonOffsetUnits).not.toBe(mat_1.polygonOffsetUnits)
  props.property_name = `Δ`
  flushSync()
  expect(vertex_colors()).toEqual([true, false]) // band 2 has no Δ
  props.property_name = `λ`
  flushSync()
  expect(vertex_colors()).toEqual([true, true])

  const mesh = threlte_stub.nodes.find(
    ({ tag, props: mesh_props }) => tag === `Mesh` && mesh_props.onpointermove,
  )
  // a set color_scale.value_range end recolors the sheets; null ends fit the data again
  const colors = () =>
    Array.from(
      (mesh?.props.geometry as BufferGeometry | undefined)?.getAttribute(`color`).array ?? [],
    )
  const fitted = colors()
  for (const [value_range, same] of [
    [[null, 2], false],
    [[null, null], true],
  ] as const) {
    props.color_scale = { value_range: [...value_range] }
    flushSync()
    expect(colors().every((val, idx) => val === fitted[idx])).toBe(same)
  }
  const on_move = mesh?.props.onpointermove as (event: unknown) => void
  // nearest corner of face (0, 1, 2) to a point on vertex 1 of band 0's sheet (0, 4, 5)
  on_move({
    point: new Vector3(0, 4, 5),
    face: { a: 0, b: 1, c: 2 },
    nativeEvent: { clientX: 1, clientY: 2 },
  })
  expect(props.hovered?.data).toMatchObject({
    property_name: `λ`,
    property_value: 0.5,
    property_values: { λ: 0.5, Δ: 2 },
  })
  // touch has no hover: a tap shows what hovering there would, and keeps it
  const on_leave = mesh?.props.onpointerleave as (event: unknown) => void
  on_leave({ nativeEvent: {} })
  expect(props.hovered).toBeNull()
  const tap = () =>
    touch_tap(mesh?.props ?? {}, { point: new Vector3(0, 4, 5), face: { a: 0, b: 1, c: 2 } })
  tap()
  expect(props.hovered?.data).toMatchObject({ property_name: `λ`, property_value: 0.5 })
  // the hovered sheet lights up in its band colour, except over a property colour map
  flushSync()
  expect(hover_highlight()).toBeNull()
  props.color_property = `band`
  flushSync()
  expect(hover_highlight()).toEqual({
    geometry: mesh?.props.geometry,
    color: brighten_hex(sheet_color(0, null, `band`)),
  })
  tap() // the tap pinned it too (see the pin test below): tapping it again hides and unpins it
  flushSync()
  expect([props.hovered, hover_highlight()]).toEqual([null, null])

  // by keyboard from the focused viewer root: each sheet at its first triangle's centroid,
  // here vertex 1 again, with the same tooltip and highlight
  expect(keys.press(`ArrowRight`)).toBe(true)
  expect(props.hovered?.data).toMatchObject({
    band_index: 0,
    position_cartesian: [0, 4, 5],
    property_value: 0.5,
  })
  expect(keys.message).toBe(`Band 1`)
  expect(hover_highlight()?.geometry).toBe(mesh?.props.geometry)
})

// The 2D slice shows up as a translucent plane plus outline, cut to the cell the data lives in:
// the Brillouin zone for a Wigner-Seitz mesh (here a 0.6-wide cube, so it differs from the
// unit cell), the Γ-centred unit cell for band-grid (parallelepiped) surfaces. Moving it
// rebuilds the geometry; (0 0 0) or a plane outside the cell draws nothing.
test(`marks the slice plane where it cuts the data's cell`, () => {
  // oxfmt-ignore
  const zone_lattice: Matrix3x3 = [[0.6, 0, 0], [0, 0.6, 0], [0, 0, 0.6]]
  const edges = centered_cell_edges(zone_lattice)
  const bz_data = {
    vertices: [],
    faces: [],
    order: 1,
    volume: 0.216,
    edges,
    k_lattice: zone_lattice,
  }
  const props = $state({
    fermi_data,
    bz_data,
    slice_plane: { miller_indices: [0, 0, 1] as Vec3, distance: 0.25 },
  })
  mount_scene(props)
  // flat [x, y, z, ...] outline positions and their values along one axis
  const outline = () => {
    const node = threlte_stub.nodes.findLast(({ tag }) => tag === `Line`)
    const geometry = node?.props.geometry as BufferGeometry | undefined
    return Array.from(geometry?.getAttribute(`position`).array ?? [])
  }
  const along = (axis: number) => outline().filter((_, idx) => idx % 3 === axis)
  const max_abs_x = () => Math.max(...along(0).map(Math.abs))
  // a closed Line (WebGPU has no LineLoop): the square z = 0.25 with its first corner repeated
  expect(along(2)).toEqual([0.25, 0.25, 0.25, 0.25, 0.25])
  expect(outline().slice(-3)).toEqual(outline().slice(0, 3))
  expect(max_abs_x()).toBeCloseTo(0.3, 6) // the zone's half-width, not the unit cell's
  props.fermi_data = { ...fermi_data, reciprocal_cell: `parallelepiped` }
  flushSync()
  expect(max_abs_x()).toBeCloseTo(0.5, 6) // band-grid surfaces fill the Γ-centred unit cell
  props.slice_plane = { miller_indices: [0, 0, 1], distance: -0.4 }
  flushSync()
  expect(along(2).every((coord) => Math.abs(coord + 0.4) < 1e-6)).toBe(true)
  // (0 0 0) defines no plane; (0 0 1) at 0.8 lies outside the cell
  // oxfmt-ignore
  for (const miller_indices of [[0, 0, 0], [0, 0, 1]] as Vec3[]) {
    props.slice_plane = { miller_indices, distance: 0.8 }
    flushSync()
    expect(threlte_stub.nodes.some(({ tag }) => tag === `Line`)).toBe(false)
  }
})

// The Scene hands k_path to the shared KPath (tints and disposal are covered in KPath.test)
// and draws the k_marker (e.g. the cursor on a FermiSlice) as the one on-top dot (KPath draws
// no sphere of its own here) until it clears with null. A hovered k-path point becomes zone
// hover data, fractional in the (sheared) k_lattice basis, and still reaches the caller.
test(`k_path mounts the band path and k_marker draws the on-top dot`, () => {
  // oxfmt-ignore
  const k_path_points: Vec3[] = [[0, 0, 0], [0.5, 0, 0], [0.5, 0.5, 0]]
  const on_kpath_hover = vi.fn()
  // oxfmt-ignore
  const sheared: Matrix3x3 = [[1, 0, 0], [1, 1, 0], [0, 0, 1]]
  const scene_props = $state<ComponentProps<typeof FermiSurfaceScene>>({
    fermi_data: { ...fermi_data, k_lattice: sheared },
    bz_data: { vertices: [], faces: [], edges: [], order: 1, volume: 1, k_lattice: sheared },
    k_path: {
      path: { points: k_path_points, labels: [null, null, null], branches: [[0, 2]] },
      on_kpath_hover,
    },
    k_marker: k_path_points[1],
    hovered: null,
  })
  mount_scene(scene_props)
  // KPath's hover proxy has one instance per path segment
  const proxy = threlte_stub.nodes.find(
    ({ tag, props }) => tag === `T` && typeof props.onpointermove === `function`,
  )
  expect((proxy?.props.is as InstancedMesh | undefined)?.count).toBe(2)
  const hover_segment = proxy?.props.onpointermove as (event: unknown) => void
  // near the far end of segment 1: k-point 2 at (0.5, 0.5, 0) = 0.5 b₂
  const nativeEvent = { clientX: 3, clientY: 4 }
  hover_segment({ point: new Vector3(0.5, 0.45, 0), instanceId: 1, nativeEvent })
  flushSync()
  const screen_position = { x: 3, y: 4 }
  expect(scene_props.hovered?.data).toMatchObject({
    position_cartesian: k_path_points[2],
    position_fractional: [0, 0.5, 0],
    screen_position,
    bz_order: 1,
  })
  expect(on_kpath_hover).toHaveBeenCalledExactlyOnceWith({
    qpoint_index: 2,
    position: screen_position,
  })
  const markers = threlte_stub.nodes.filter(
    ({ tag, props }) => tag === `Mesh` && props.position === scene_props.k_marker,
  )
  expect(markers.map(({ props }) => props.renderOrder)).toEqual([1001])
  scene_props.k_marker = null
  flushSync()
  expect(threlte_stub.nodes.some(({ props }) => props.renderOrder === 1001)).toBe(false)
})

// A click on a sheet pins its tooltip where it was clicked, and the sheet stays lit; a tap on
// the other sheet moves the pin, one on the pinned sheet hides and unpins it. The viewer is
// mounted around the real scene (navigator.gpu stubbed).
test(`a sheet click pins its tooltip; it again, empty space or Escape unpin`, async () => {
  Object.defineProperty(navigator, `gpu`, { value: {}, configurable: true })
  onTestFinished(() => void Reflect.deleteProperty(navigator, `gpu`))
  const mounted = mount(FermiSurface, { target: document.body, props: { fermi_data } })
  onTestFinished(() => unmount(mounted))
  flushSync()
  // the two drawn sheets (band 1 has no geometry), hit at the first corner of their triangle
  const sheets = threlte_stub.nodes
    .filter(({ tag, props }) => tag === `Mesh` && props.onclick)
    .map(({ props }, idx) => ({
      props,
      hit: {
        point: new Vector3(
          ...(props.geometry as BufferGeometry).getAttribute(`position`).array,
        ),
        face: { a: 0, b: 1, c: 2 },
        eventObject: { uuid: `sheet ${idx}` }, // what a tap holds
      },
    }))
  expect(sheets).toHaveLength(2)
  const [sheet_0, sheet_2] = sheets
  const lit = (mark_idx: 0 | 1) =>
    hover_highlight()?.geometry === sheets[mark_idx].props.geometry
  const driver = scene_pin_driver(doc_query(`.fermi-surface`), [sheet_0, sheet_2])
  const text = await pin_cycle(driver, { keyboard: true, lit })
  expect(text).toMatch(/Band 1/)

  const pinned_tooltip = () => document.querySelector(`.plot-tooltip.pinned`)
  touch_tap(sheet_0.props, sheet_0.hit, { clientX: 5, clientY: 5 })
  flushSync()
  expect([pinned_tooltip()?.textContent, lit(0)]).toEqual([
    expect.stringMatching(/Band 1/),
    true,
  ])
  touch_tap(sheet_2.props, sheet_2.hit, { clientX: 9, clientY: 9 })
  flushSync()
  expect([pinned_tooltip()?.textContent, lit(1)]).toEqual([
    expect.stringMatching(/Band 3/),
    true,
  ])
  touch_tap(sheet_2.props, sheet_2.hit, { clientX: 9, clientY: 9 })
  flushSync()
  expect([document.querySelector(`.plot-tooltip`), hover_highlight()]).toEqual([null, null])
})
