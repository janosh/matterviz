// KPath against the recording Threlte stub (no WebGPU renderer)
import KPath from '#lib/brillouin/KPath.svelte'
import type { Vec2, Vec3 } from '#lib/math.ts'
import { TouchTaps } from '#lib/scene/interactivity.ts'
import { type ComponentProps, flushSync, mount, unmount } from 'svelte'
import {
  Color,
  Group,
  type InstancedMesh,
  Matrix4,
  type MeshBasicMaterial,
  Vector3,
} from 'three/webgpu'
import { expect, test, vi } from 'vite-plus/test'
import { threlte_stub } from '../isosurface/threlte-stub.ts'

type KMarker = { position: Vec3; color: string }

vi.mock(`@threlte/core`, async (original) =>
  (await import(`../isosurface/threlte-stub.ts`)).mock_threlte_core(original),
)

// A segment hover reports its nearer endpoint's q-point, and the proxy's pick_rank lets it win
// over the zone or IBZ wedge it is drawn through (front_hit). Segments touching the hovered q-point
// tint over the highlighted range. A new path or marker set reuses the instanced meshes (a new
// one compiles new shaders), replacing them only to grow. Threlte drops an unregistered mesh's
// handlers without a pointerleave, so a new path or unmount while hovered must clear the
// hover itself. Props spread from a fresh object per hover must keep an
// unchanged path's meshes (their teardown cleared that hover) and sphere args.
// Markers are one instanced mesh, sharing a material, as they change on every band hover.
test(`k-path hover, tints, label chips, mesh disposal and hover reset`, async () => {
  const on_kpath_hover = vi.fn()
  // oxfmt-ignore
  const k_path_points: Vec3[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 0]]
  const path = (points: Vec3[]) => ({
    points,
    labels: [`Γ`, null, `X`, `Γ`, null].slice(0, points.length),
    branches: [[0, points.length - 1] as Vec2],
  })
  let props: ComponentProps<typeof KPath> = $state.raw({
    path: path(k_path_points),
    hovered_k_point: [0.5, 0, 0],
    highlighted_k_points: [k_path_points[2]],
    k_markers: [{ position: [0.5, 0.5, 0], color: `#e74c3c` }],
    on_kpath_hover,
    touch_hover: new TouchTaps().wrap,
    size: 1,
  })
  // the scene props pass on their own, as FermiSurfaceScene and BrillouinZoneScene do
  const own_props: Record<PropertyKey, number> = { size: 1, edge_width: 0 }
  const spread = new Proxy({} as typeof props, {
    get: (_target, key) => own_props[key] ?? Reflect.get(props, key),
  })
  const component = mount(KPath, { target: document.body, props: spread })
  flushSync()
  // without the label anchors, which are Groups
  const meshes = (tag = `T`) =>
    threlte_stub.nodes
      .filter((node) => node.tag === tag && !(node.props.is instanceof Group))
      .map((node) => node.props)
  const [line, proxy] = meshes().map((node_props) => node_props.is as InstancedMesh)
  const on_move = meshes()[1].onpointermove as (event: unknown) => void
  const nativeEvent = new PointerEvent(`pointermove`, { clientX: 40, clientY: 30 })
  expect(proxy.userData.pick_rank).toBe(2)
  expect(line.geometry).toMatchObject({ parameters: { radialSegments: 48 } })
  expect(proxy.geometry).toMatchObject({ parameters: { radialSegments: 8 } })
  // the invisible hover tube is far wider than the drawn line, so the cursor snaps to the path
  const radius = ({ instanceMatrix: { array } }: InstancedMesh) =>
    Math.hypot(...array.slice(0, 3))
  expect(radius(proxy) / radius(line)).toBeCloseTo(0.05 / 0.006, 6) // Float32 instance matrices
  on_move({ point: new Vector3(0.9, 0.9, 0), instanceId: 2, nativeEvent }) // nearer to q-point 2
  on_move({ point: new Vector3(...k_path_points[3]), instanceId: 2, nativeEvent })
  expect(on_kpath_hover.mock.calls).toStrictEqual([
    [{ qpoint_index: 2, position: { x: 40, y: 30 } }],
    [{ qpoint_index: 3, position: { x: 40, y: 30 } }],
  ])
  // k_markers: unlit dots drawn over everything (sheets they sit on included), instanced
  const marker_mesh = () =>
    meshes()
      .map((node_props) => node_props.is as InstancedMesh)
      .find((mesh) => mesh.renderOrder === 1000)
  const material = marker_mesh()?.material as MeshBasicMaterial
  expect([material.type, material.depthTest]).toStrictEqual([`MeshBasicMaterial`, false])
  expect(meshes(`MeshBasicMaterial`)).toStrictEqual([])
  // markers follow k_markers: moved, recoloured, added, then dropped
  const marker_state = () => {
    const mesh = marker_mesh()
    if (!mesh) return [[], []]
    const instances = [...Array(mesh.count).keys()]
    const position = (idx: number) =>
      new Vector3().setFromMatrixPosition(mesh.getMatrixAt(idx, new Matrix4())).toArray()
    return [
      instances.map((idx) => position(idx).map((coord) => Math.round(coord * 1e6) / 1e6)),
      instances.map((idx) => `#${mesh.getColorAt(idx, new Color()).getHexString()}`),
    ]
  }
  // oxfmt-ignore
  const new_markers: KMarker[] = [{ position: [0.2, 0, 0], color: `#d48860` }, { position: [1, 0.4, 0], color: `#e74c3c` }]
  const marker_props = props
  const marker_sets: KMarker[][] = [
    marker_props.k_markers ?? [],
    new_markers,
    new_markers.slice(1),
    [],
  ]
  for (const k_markers of marker_sets) {
    props = { ...marker_props, k_markers }
    flushSync()
    expect(marker_state()).toStrictEqual([
      k_markers.map(({ position }) => position),
      k_markers.map(({ color }) => color),
    ])
    if (k_markers.length) expect(marker_mesh()?.material).toBe(material)
  }
  // fewer markers than before keep the mesh, more grow a new one
  props = { ...props, k_markers: new_markers }
  flushSync()
  const two_marker_mesh = marker_mesh()
  props = { ...props, k_markers: new_markers.slice(1) }
  flushSync()
  expect(marker_mesh()).toBe(two_marker_mesh)
  props = { ...props, k_markers: [...new_markers, ...new_markers] }
  flushSync()
  expect(marker_mesh()).not.toBe(two_marker_mesh)
  expect(marker_mesh()?.count).toBe(4)
  props = { ...props, k_markers: [{ position: [0.5, 0.5, 0], color: `#e74c3c` }] }
  flushSync()

  // segments 1 and 2 touch q-point 2 and win over the range, segment 0 is only in range
  const sphere_args = meshes(`SphereGeometry`).map((node_props) => node_props.args)
  expect(sphere_args).toStrictEqual([
    [0.0075, 32, 32],
    [0.0075, 32, 32],
    [0.015, 32, 32],
  ])
  props = { ...props, hovered_qpoint_index: 2, highlighted_qpoint_range: [0, 2] }
  flushSync()
  const colors = [0, 1, 2].map((idx) => line.getColorAt(idx, new Color()).getHexString())
  expect(colors).toStrictEqual([`b07000`, `e8401c`, `e8401c`])
  const same_args = meshes(`SphereGeometry`).map(({ args }, idx) => args === sphere_args[idx])
  expect(same_args).toStrictEqual([true, true, true])
  expect(meshes()[0].is).toBe(line)
  expect(on_kpath_hover).toHaveBeenCalledTimes(2) // no extra report from the tint pass

  const disposed: string[] = []
  for (const [name, mesh] of Object.entries({ line, proxy }))
    mesh.addEventListener(`dispose`, () => disposed.push(name))
  // a shorter path draws fewer instances of the same meshes, moved to its segments
  props = { ...props, path: path(k_path_points.slice(0, 3)) }
  flushSync()
  expect(disposed).toStrictEqual([])
  expect(meshes().map((node_props) => node_props.is)).toStrictEqual([
    line,
    proxy,
    marker_mesh(),
  ])
  expect(meshes().map((node_props) => (node_props.is as InstancedMesh).count)).toStrictEqual([
    2, 2, 1,
  ])
  const segment_end = new Vector3().setFromMatrixPosition(line.getMatrixAt(1, new Matrix4()))
  expect(segment_end.toArray()).toStrictEqual([1, 0.5, 0]) // the middle of X→(1, 1, 0)
  expect(proxy.boundingSphere).toBeNull() // refit to the moved instances on the next raycast
  // a longer one grows new meshes and frees the old
  props = { ...props, path: path([...k_path_points, [0, 1, 0]]) }
  flushSync()
  expect(disposed.toSorted()).toStrictEqual([`line`, `proxy`])
  // Shrinking across detail tiers improves the line without replacing its instance buffers.
  const points = Array.from({ length: 514 }, (_unused, idx): Vec3 => [idx / 513, 0, 0])
  props = { ...props, path: { points, labels: points.map(() => null), branches: [[0, 513]] } }
  flushSync()
  const dense_line = meshes()[0].is as InstancedMesh
  expect(dense_line.geometry).toMatchObject({ parameters: { radialSegments: 20 } })
  const dispose = vi.spyOn(dense_line.geometry, `dispose`)
  props = { ...props, path: path(k_path_points.slice(0, 3)) }
  flushSync()
  expect(meshes()[0].is).toBe(dense_line)
  expect(dense_line.geometry).toMatchObject({ parameters: { radialSegments: 48 } })
  expect(dispose).toHaveBeenCalledOnce()

  // chips tint at a highlighted k-point and report their q-point with the pointer position
  const chips = [...document.querySelectorAll<HTMLElement>(`.sym-label`)]
  const chip_state = chips.flatMap((chip) => [chip.textContent?.trim(), chip.style.fontWeight])
  expect(chip_state).toStrictEqual([`Γ`, ``, `X`, `bold`])
  chips[1].dispatchEvent(new PointerEvent(`pointerenter`, { clientX: 12, clientY: 34 }))
  chips[1].dispatchEvent(new PointerEvent(`pointerleave`))

  const on_new_move = meshes()[1].onpointermove as (event: unknown) => void
  const point = new Vector3(...k_path_points[0])
  on_new_move({ point, instanceId: 0, nativeEvent: new PointerEvent(`pointermove`) })
  await unmount(component)
  expect(threlte_stub.nodes).toStrictEqual([])
  const hovered = on_kpath_hover.mock.calls.map(([hover]) => hover?.qpoint_index ?? hover)
  expect(hovered).toStrictEqual([2, 3, null, 2, null, 0, null]) // null on leave, rebuild and unmount
  expect(on_kpath_hover).toHaveBeenNthCalledWith(4, {
    qpoint_index: 2,
    position: { x: 12, y: 34 },
  })
})
