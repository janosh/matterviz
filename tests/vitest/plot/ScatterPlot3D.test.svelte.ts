import { ScatterPlot3D, ScatterPlot3DControls } from '#lib/plot/index.ts'
import ScatterPlot3DScene from '#lib/plot/scatter-3d/ScatterPlot3DScene.svelte'
import Surface3D from '#lib/plot/scatter-3d/Surface3D.svelte'
import ReferencePlane from '#lib/plot/scatter-3d/ReferencePlane.svelte'
import ReferenceLine3D from '#lib/plot/scatter-3d/ReferenceLine3D.svelte'
import type { Vec2 } from '#lib/math.ts'
import ScatterTestPage from '../../../src/routes/test/scatter-plot-3d/+page.svelte'
import type {
  AxisConfig3D,
  DataSeries3D,
  DisplayConfig3D,
  InternalPoint3D,
  Scatter3DHandlerEvent,
  Surface3DConfig,
} from '#lib/plot/core/types.ts'
import {
  hover_halo_radius,
  normalize_to_scene,
  sample_surface,
  get_3d_auto_ranges,
  span_or,
} from '#lib/plot/scatter-3d/scene-coords.ts'
import * as scene_coords from '#lib/plot/scatter-3d/scene-coords.ts'
import { mount_scene } from '../scene/mount.ts'
import { brighten_hex } from '#lib/scene/index.ts'
import { type ComponentProps, createRawSnippet, flushSync, mount, tick, unmount } from 'svelte'
import type { BufferGeometry, Object3D } from 'three/webgpu'
import {
  ClippingGroup,
  EdgesGeometry,
  FrontSide,
  InstancedMesh,
  Color,
  Line,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Raycaster,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
} from 'three/webgpu'
import { SETTLE_MS } from '#lib/plot/core/settling-tween.svelte.ts'
import { type InstanceTween, srgb_parser } from '#lib/plot/scatter-3d/instance-tween.svelte.ts'
import { export_figure } from 'svelte-widgets/figure-export'
import type * as colors from '#lib/colors/index.ts'
import { tooltip_paint } from '#lib/colors/index.ts'
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vite-plus/test'
import {
  bind_props,
  expect_plot_controls,
  expect_shortcuts_in_pane,
  expect_tooltip_paint,
  export_via_pane,
  mock_fullscreen,
  mount_sized,
  query,
  set_input,
  stub_reduced_motion,
} from '../setup.ts'

vi.mock(`$app/env`, () => ({ browser: false }))
// spied on to count tooltip paint derivations per tween frame
vi.mock(`#lib/colors/index.ts`, async (import_original) => {
  const actual = await import_original<typeof colors>()
  return { ...actual, tooltip_paint: vi.fn(actual.tooltip_paint) }
})
// jsdom has no WebGPU canvas to rasterize; the export test checks which figure is exported
vi.mock(`svelte-widgets/figure-export`, async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  export_figure: vi.fn(async () => new Blob([`png`], { type: `image/png` })),
}))
vi.mock(`$app/state`, () => ({
  page: {
    url: {
      get searchParams(): never {
        throw new Error(`Cannot access url.searchParams on a page with prerendering enabled`)
      },
    },
  },
}))

// The bounding sphere the scene wrote for a marker mesh is exactly the one three computes
const expect_three_bounds = (mesh: InstancedMesh) => {
  const written = mesh.boundingSphere?.clone()
  mesh.computeBoundingSphere()
  expect(written).toStrictEqual(mesh.boundingSphere)
}

// the [0, 4]^3 data box most scene tests draw in
const box_ranges: Record<`x` | `y` | `z`, Vec2> = { x: [0, 4], y: [0, 4], z: [0, 4] }

const basic_series: DataSeries3D = {
  x: [1, 2, 3, 4, 5],
  y: [2, 4, 6, 8, 10],
  z: [1, 1, 2, 2, 3],
  point_style: { fill: `steelblue`, radius: 5 },
  label: `Test Series`,
}

const grid_surface: Surface3DConfig = {
  type: `grid`,
  x_range: [-10, 10],
  y_range: [-1, 1],
  resolution: 10,
  z_fn: (x_coord, y_coord) => x_coord * x_coord + y_coord * y_coord,
  color: `#3498db`,
  opacity: 0.7,
}

const parametric_surface: Surface3DConfig = {
  type: `parametric`,
  u_range: [0, Math.PI * 2],
  v_range: [0, Math.PI],
  resolution: [10, 10],
  parametric_fn: (u_param, v_param) => ({
    x: Math.sin(v_param) * Math.cos(u_param) * 10,
    y: Math.sin(v_param) * Math.sin(u_param) * 0.5,
    z: Math.cos(v_param) * 0.5,
  }),
  opacity: 0.6,
}

const triangulated_surface: Surface3DConfig = {
  type: `triangulated`,
  points: [
    { x: -10, y: 0, z: 0 },
    { x: 10, y: 0, z: 0 },
    { x: 0.5, y: 1, z: 0.5 },
  ],
  triangles: [[0, 1, 2]],
  opacity: 0.8,
}

test.each([`surface`, `axes`, `reference plane`] as const)(
  `%s releases replaced geometry without Threlte retaining or disposing it again`,
  async (kind) => {
    const inputs = $state({ extent: 1 })
    const { scene, disposable_objects, unmount_scene } = mount_scene((anchor) => {
      if (kind === `surface`)
        return Surface3D(anchor, {
          config: {
            type: `grid`,
            resolution: 3,
            wireframe: true,
            z_fn: (coord_x: number, coord_y: number) => coord_x + coord_y,
          },
          get x_range(): [number, number] {
            return [0, inputs.extent]
          },
        })
      if (kind === `reference plane`)
        return ReferencePlane(anchor, {
          ref_plane: { type: `xy`, z: 0, style: { wireframe: true } },
          get ranges(): ComponentProps<typeof ReferencePlane>[`ranges`] {
            return { x: [0, inputs.extent], y: [0, 1], z: [0, 1] }
          },
        })
      return ScatterPlot3DScene(anchor, {
        get ranges(): ComponentProps<typeof ScatterPlot3DScene>[`ranges`] {
          return { x: [0, inputs.extent], y: [0, inputs.extent], z: [0, inputs.extent] }
        },
        x_axis: { ticks: [0, 1] },
        y_axis: { ticks: [0, 1] },
        z_axis: { ticks: [0, 1] },
        display: { show_axis_labels: false },
        gizmo: false,
      })
    })
    const geometries = new Map<BufferGeometry, ReturnType<typeof vi.spyOn>>()
    try {
      for (const extent of [1, 2, 4, 1]) {
        inputs.extent = extent
        flushSync()
        const active = new Set<BufferGeometry>()
        scene.traverse((object) => {
          if (!(object instanceof Mesh || object instanceof Line)) return
          const { geometry } = object
          // Background planes own their constructor-created geometry through Threlte.
          if ([`BufferGeometry`, `WireframeGeometry`].includes(geometry.type))
            active.add(geometry)
        })
        expect(active.size).toBe(kind === `axes` ? 21 : 2)
        for (const geometry of active) {
          if (!geometries.has(geometry))
            geometries.set(geometry, vi.spyOn(geometry, `dispose`))
        }
        for (const [geometry, dispose] of geometries) {
          expect(dispose).toHaveBeenCalledTimes(active.has(geometry) ? 0 : 1)
          if (!active.has(geometry)) expect(disposable_objects.has(geometry)).toBe(false)
        }
      }
    } finally {
      await unmount_scene()
    }
    for (const dispose of geometries.values()) expect(dispose).toHaveBeenCalledTimes(1)
  },
)

// A translucent surface folding over itself (a torus) draws in grid order, so without a depth
// pre-pass its far layer shows through the near one only in the rows drawn first. The
// depth-only twin shares the geometry and sorts right before the surface: same renderOrder and
// position, lower id. Opaque surfaces skip it.
test(`translucent surfaces get a depth-only pre-pass drawn right before them`, async () => {
  const inputs = $state<{ opacity: number; double_sided?: boolean; resolution?: number }>({
    opacity: 0.6,
  })
  const { scene, unmount_scene } = mount_scene((anchor) =>
    Surface3D(anchor, {
      get config(): Surface3DConfig {
        return { ...grid_surface, ...inputs }
      },
    }),
  )
  onTestFinished(unmount_scene)
  flushSync()
  const meshes = () => find_objects(scene, Mesh)
  const [depth_pass, surface] = meshes()
  expect(meshes()).toHaveLength(2)
  const depth_material = depth_pass.material as MeshBasicMaterial
  const surface_material = surface.material as MeshBasicMaterial
  // one depth draw, a few units behind the surface so its front layer passes the depth test
  expect(depth_material).toMatchObject({
    colorWrite: false,
    transparent: true,
    forceSinglePass: true,
    side: surface_material.side,
  })
  expect(depth_material.polygonOffsetUnits).toBeGreaterThan(0)
  expect(surface_material).toMatchObject({ colorWrite: true, transparent: true })
  const { geometry } = surface
  // the front face of a z = f(x, y) grid looks up, where the lights and a single-sided view are
  const normals = geometry.getAttribute(`normal`)
  for (let idx = 0; idx < normals.count; idx++) expect(normals.getY(idx)).toBeGreaterThan(0)
  expect(depth_pass.geometry).toBe(geometry)
  expect(depth_pass.id).toBeLessThan(surface.id)
  expect(depth_pass.renderOrder).toBe(surface.renderOrder)
  expect(depth_pass.matrixWorld.equals(surface.matrixWorld)).toBe(true)
  expect(depth_pass.visible).toBe(true)
  // a single-sided surface's pre-pass must not write depth for the back faces it culls
  inputs.double_sided = false
  flushSync()
  expect((depth_pass.material as MeshBasicMaterial).side).toBe(FrontSide)
  inputs.opacity = 1
  flushSync()
  expect(depth_pass.visible).toBe(false)
  // restyling (a fresh config with the same shape) keeps the geometry; a shape edit rebuilds it
  expect(surface.geometry).toBe(geometry)
  inputs.resolution = 5
  flushSync()
  expect(surface.geometry).not.toBe(geometry)
  expect(surface.geometry.getAttribute(`position`).count).toBe(25)
})

// A descending axis range must not drop an extended line or shrink a normal-defined plane
test(`reference line and plane span a reversed axis range`, async () => {
  const ranges = { x: [100, 0] as Vec2, y: [0, 1] as Vec2, z: [0, 1] as Vec2 }
  const { scene, unmount_scene } = mount_scene((anchor) => {
    ReferenceLine3D(anchor, {
      ref_line: { type: `line`, p1: [0, 0, 0], p2: [1, 0.01, 0.01] },
      ranges,
    })
    return ReferencePlane(anchor, {
      ref_plane: { type: `normal`, normal: [0, 0, 1], point: [50, 0.5, 0.5] },
      ranges,
    })
  })
  flushSync()
  onTestFinished(unmount_scene)
  // Line2 is a Mesh subclass, told apart by `type`
  const [line, plane] = [`Line2`, `Mesh`].map((type) =>
    find_objects(scene, Mesh).find((mesh) => mesh.type === type),
  )
  // data x=0 to x=100 runs from scene x +5 to -5 on the reversed axis
  const ends = [`instanceStart`, `instanceEnd`].map((name) =>
    line?.geometry.getAttribute(name).getX(0),
  )
  expect(ends).toStrictEqual([5, -5])
  // the plane covers the full x extent, not just twice the unit y/z spans
  const xs = [...(plane?.geometry.getAttribute(`position`).array ?? [])].filter(
    (_, idx) => idx % 3 === 0,
  )
  expect(Math.min(...xs)).toBeLessThanOrEqual(-5)
  expect(Math.max(...xs)).toBeGreaterThanOrEqual(5)
})

// An unnamed plane's position must not share a key with another plane's numeric id: duplicate
// keys throw, and a toggled plane would otherwise rebuild (or replace) its neighbours
test(`reference planes key by id or position without collisions across visibility toggles`, async () => {
  const visible = $state({ first: false })
  const { scene, unmount_scene } = mount_scene((anchor) =>
    ScatterPlot3DScene(anchor, {
      get ref_planes() {
        return [
          { type: `xy` as const, z: 0.2, visible: visible.first },
          { type: `xy` as const, z: 0.5 },
          { type: `xy` as const, z: 0.8, id: 1 },
        ]
      },
      ranges: { x: [0, 1], y: [0, 1], z: [0, 1] },
      display: { show_axes: false },
      gizmo: false,
    }),
  )
  onTestFinished(unmount_scene)
  flushSync()
  // the background planes use PlaneGeometry, reference planes a plain BufferGeometry quad
  const planes = () =>
    find_objects(scene, Mesh).filter((mesh) => mesh.geometry.type === `BufferGeometry`)
  const before = planes()
  expect(before).toHaveLength(2)
  visible.first = true
  flushSync()
  const after = planes()
  expect(after).toHaveLength(3)
  for (const mesh of before) expect(after).toContain(mesh)
})

// Every object under `root` of the given class
const find_objects = <Ctor extends new (...args: never[]) => Object3D>(
  root: Object3D,
  type: Ctor,
): InstanceType<Ctor>[] => {
  const found: InstanceType<Ctor>[] = []
  root.traverse((object) => {
    if (object instanceof type) found.push(object as InstanceType<Ctor>)
  })
  return found
}

// Default ticks follow each box edge's drawn length: user z is half as long as x and y, so it
// gets ~half the labels instead of crowding them (the surface demo's z range read
// −0.2, −0.1, …, 0.4 on the short edge). An explicit count still wins, and explicit positions
// outside the axis range draw no label hanging off the box.
test.each<[number | number[] | undefined, string[]]>([
  [undefined, [`−0.2`, `0`, `0.2`, `0.4`]],
  [8, [`−0.2`, `−0.1`, `0`, `0.1`, `0.2`, `0.3`, `0.4`]],
  [[-0.6, 0, 0.6], [`0`]],
])(`z ticks=%s on the short edge read %j`, (ticks, expected) => {
  const { unmount_scene } = mount_scene((anchor) =>
    ScatterPlot3DScene(anchor, {
      series: [],
      ranges: { x: [-1, 1], y: [-1, 1], z: [-0.25, 0.45] },
      z_axis: { ticks },
      gizmo: false,
    }),
  )
  onTestFinished(unmount_scene)
  flushSync()
  const labels = [...document.querySelectorAll(`.tick-label`)].map((node) => node.textContent)
  const unit_ticks = [`−1`, `−0.5`, `0`, `0.5`, `1`] // x and y
  expect(labels).toStrictEqual([...unit_ticks, ...unit_ticks, ...expected])
})

test(`ScatterPlot3DScene keeps data in the box, idles, and hovers in data coordinates`, async () => {
  // Scene position of a data point in the [0, 4]^3 test box: user z is Three.js y, user y
  // its -z, which keeps a right-handed helix right-handed
  const scene_pos = (data_x: number, data_y: number, data_z: number) => [
    normalize_to_scene(data_x, [0, 4], 10),
    normalize_to_scene(data_z, [0, 4], 5),
    -normalize_to_scene(data_y, [0, 4], 10),
  ]
  const state = $state<{
    series: DataSeries3D[]
    hovered_point: InternalPoint3D | null
    ranges: Record<`x` | `y` | `z`, Vec2>
  }>({
    series: [
      {
        x: [1, 2, 3, 3.5, 9, 1],
        y: [1, 1, 3, 0.5, 1, 1],
        z: [1, 3, 3, 2, 1, -5],
        line_style: { color: `red` },
      },
    ],
    hovered_point: null,
    ranges: { x: [0, 4], y: [0, 4], z: [0, 4] },
  })
  const portal = document.createElement(`div`)
  document.body.append(portal)
  const tooltip = createRawSnippet((data: () => Scatter3DHandlerEvent) => ({
    render: () => `<span class="tip"></span>`,
    setup: (node: Element) => {
      $effect(() => {
        const { x, y, z, fullscreen } = data()
        node.textContent = `${x},${y},${z} ${fullscreen}`
      })
    },
  }))
  // z is undefined off the unit disk
  const hemisphere: Surface3DConfig = {
    type: `grid`,
    resolution: 25,
    x_range: [-1, 1],
    y_range: [-1, 1],
    z_fn: (x_val, y_val) => Math.sqrt(1 - x_val ** 2 - y_val ** 2),
  }
  const on_point_hover = vi.fn()
  const { scene, render_frame, unmount_scene } = mount_scene((anchor) =>
    ScatterPlot3DScene(
      anchor,
      bind_props(
        {
          on_point_hover,
          // same tick options as the 2D axes: an interval used to yield no ticks, a map 5 defaults,
          // a `d` format turned 0.5 steps into duplicate integer labels
          x_axis: { label: `&alpha;<sub>x</sub>`, ticks: -1 },
          y_axis: { ticks: { 0: `a`, 2: `b`, 9: `out of range` } },
          z_axis: { ticks: 8, format: `d` },
          point_tween: { duration: 0 }, // data swaps below land at once, however slow the run
          gizmo: false,
          display: { show_bounding_box: true },
          surfaces: [hemisphere],
          fullscreen: true,
          tooltip,
          tooltip_portal: portal,
        },
        state,
      ),
    ),
  )
  flushSync()
  const instances = () => {
    const [mesh, ...stale] = find_objects(scene, InstancedMesh)
    expect(stale).toHaveLength(0)
    return mesh
  }
  const position_of = (idx: number) => {
    const matrix = new Matrix4()
    instances().getMatrixAt(idx, matrix)
    return new Vector3().setFromMatrixPosition(matrix).toArray()
  }
  const tip_text = () => portal.querySelector(`.tip`)?.textContent
  onTestFinished(unmount_scene)
  // axis labels are HTML like the 2D axes' (a plain-text span showed the markup verbatim)
  const labels = [...document.querySelectorAll(`.axis-label`)].map((node) => node.innerHTML)
  expect(labels).toStrictEqual([`α<sub>x</sub>`, `Y`, `Z`])
  const tick_labels = [...document.querySelectorAll(`.tick-label`)].map(
    (node) => node.textContent,
  )
  expect(tick_labels).toStrictEqual([
    `0`,
    `1`,
    `2`,
    `3`,
    `4`,
    `a`,
    `b`,
    `0`,
    `1`,
    `2`,
    `3`,
    `4`,
  ])
  expect(instances().count).toBe(4)
  expect(position_of(1)).toStrictEqual(scene_pos(2, 1, 3))
  expect_three_bounds(instances())
  const [group, ...others] = find_objects(scene, ClippingGroup)
  expect(others).toHaveLength(0)
  // the planes keep the 10 x 5 x 10 box (user z is Three.js y) and cut just outside it
  const inside = (point: number[]) =>
    group.clippingPlanes.every(
      (plane) => plane.distanceToPoint(new Vector3().fromArray(point)) >= 0,
    )
  // oxfmt-ignore
  const probes = [[5, 2.5, 5], [0, 0, 0], [5.1, 0, 0], [0, 2.6, 0], [0, 0, -5.1]]
  expect(probes.map(inside)).toStrictEqual([true, true, false, false, false])
  // the series line and the surface are clipped, the point mesh is range-filtered
  expect(group.getObjectsByProperty(`type`, `Line2`)).toHaveLength(1)
  const surface = find_objects(group, Mesh).find((mesh) => mesh.type === `Mesh`)?.geometry
  for (const name of [`position`, `normal`])
    expect([...(surface?.getAttribute(name).array ?? [])].every(Number.isFinite)).toBe(true)
  // triangles touching a NaN vertex are dropped
  expect(surface?.index?.count).toBeGreaterThan(0)
  expect(surface?.index?.count).toBeLessThan(24 * 24 * 6)
  const edges = find_objects(scene, LineSegments).filter(
    (line) => line.geometry instanceof EdgesGeometry,
  )
  expect(edges).toHaveLength(1)
  for (let frame = 0; frame < 3; frame++) render_frame()
  expect(Array.from({ length: 5 }, render_frame)).toStrictEqual(Array(5).fill(false))
  // fresh ranges with the same bounds (a host's axis label edit) rebuild nothing
  const normalized = vi.spyOn(scene_coords, `normalize_to_scene`)
  state.ranges = { x: [0, 4], y: [0, 4], z: [0, 4] }
  flushSync()
  expect(normalized).not.toHaveBeenCalled()
  expect(render_frame()).toBe(false)

  state.hovered_point = { x: 2, y: 1, z: 3, series_idx: 0, point_idx: 1 }
  flushSync()
  render_frame()
  expect(tip_text()).toBe(`2,1,3 true`)
  // the hover halo is the one mesh drawn without depth testing, glowing in the marker's hue
  const halo = find_objects(scene, Mesh).findLast(
    (mesh) => !Array.isArray(mesh.material) && !mesh.material.depthTest,
  )
  expect(halo?.position.toArray()).toStrictEqual(scene_pos(2, 1, 3))
  const marker = new Color()
  instances().getColorAt(1, marker)
  const halo_color = (halo?.material as MeshBasicMaterial | undefined)?.color
  expect(`#${halo_color?.getHexString()}`).toBe(brighten_hex(`#${marker.getHexString()}`))
  // a hair outside the marker on the markers' own smooth sphere, so the outlines are concentric
  const marker_matrix = new Matrix4()
  instances().getMatrixAt(1, marker_matrix)
  const marker_radius = new Vector3().setFromMatrixScale(marker_matrix).x
  expect(halo?.scale.x).toBeCloseTo(1.04 * marker_radius, 12)
  expect(halo?.geometry).toBe(instances().geometry)
  const { geometry } = instances()
  assert(geometry instanceof SphereGeometry)
  const { widthSegments, heightSegments } = geometry.parameters
  expect([widthSegments, heightSegments]).toStrictEqual([32, 32])
  // outgrowing the mesh's capacity swaps in a larger one and renders again, and the
  // tooltip follows the same logical point to its new values
  state.series = [{ x: [0, 1, 2, 3, 4], y: [4, 3, 2, 1, 0], z: [0, 1, 2, 3, 4] }]
  flushSync()
  expect(render_frame()).toBe(true)
  expect(instances().count).toBe(5)
  expect(position_of(4)).toStrictEqual(scene_pos(4, 0, 4))
  expect(state.hovered_point).toMatchObject({ x: 1, y: 3, z: 1, point_idx: 1 })
  expect(tip_text()).toBe(`1,3,1 true`)
  expect(on_point_hover).not.toHaveBeenCalled()
  // the point is gone: hover clears instead of describing a stale point, and the host
  // hears so (ScatterPlot3D's `hovered` would otherwise stay true)
  state.series = [{ x: [1], y: [1], z: [1] }]
  flushSync()
  expect(state.hovered_point).toBeNull()
  expect(tip_text()).toBeUndefined()
  expect(on_point_hover).toHaveBeenCalledExactlyOnceWith(null)
})

// The default tooltip is a PlotTooltip painted per tooltip_paint (an opaque marker fill as is,
// a translucent one flattened); tooltip=false drops it (the hover halo stays). Its rows stay
// start-aligned on a page that centers text, and a NaN color value gets no `value: NaN` row.
test.each<[string, false | undefined, boolean]>([
  [`#ffffff`, undefined, true],
  [`rgba(255, 255, 255, 0.5)`, undefined, true],
  [`#ffffff`, false, false],
])(`3D tooltip fill %s, tooltip=%s shown: %s`, (fill, tooltip, shown) => {
  document.body.style.textAlign = `center`
  onTestFinished(() => {
    document.body.style.textAlign = ``
  })
  const { unmount_scene } = mount_scene((anchor) =>
    ScatterPlot3DScene(anchor, {
      series: [{ x: [1], y: [1], z: [1], point_style: { fill }, color_values: [NaN] }],
      hovered_point: { x: 1, y: 1, z: 1, series_idx: 0, point_idx: 0 },
      ranges: box_ranges,
      gizmo: false,
      tooltip,
    }),
  )
  onTestFinished(unmount_scene)
  flushSync()
  const tip = document.querySelector<HTMLElement>(`.plot-tooltip`)
  expect(tip !== null).toBe(shown)
  if (!tip) return
  expect_tooltip_paint(tip, fill)
  expect(getComputedStyle(tip).textAlign).toBe(`start`)
  expect(tip.textContent).not.toContain(`value`)
})

// The plot root's one tab stop walks the in-range markers like the 2D ScatterPlot cursor
// (KeyWalk). Enter clicks the cursor's point, or without on_point_click pins its tooltip, which
// the first Escape then unpins before the next clears the cursor. Keys pick up from the
// marker the mouse hovers. A touch tap (touch has no hover) is such a click on the point too.
test.each([
  [true, [true, false, false]],
  [false, [true, true, false]],
])(
  `ScatterPlot3DScene walks, clicks and clears its markers by keyboard, on_point_click: %s`,
  (clickable, escapes) => {
    const [on_point_hover, on_point_click] = [vi.fn(), vi.fn()]
    const state = $state<{ hovered_point: InternalPoint3D | null }>({ hovered_point: null })
    const { dom, keys, unmount_scene } = mount_scene((anchor) =>
      ScatterPlot3DScene(
        anchor,
        bind_props(
          {
            // x=9 falls outside the x range, so the cursor skips it
            series: [
              { x: [1, 2], y: [1, 1], z: [1, 1], label: `A` },
              { x: [3, 9], y: [1, 1], z: [1, 1] },
            ],
            ranges: box_ranges,
            gizmo: false,
            on_point_hover,
            on_point_click: clickable ? on_point_click : undefined,
          },
          state,
        ),
      ),
    )
    onTestFinished(unmount_scene)
    flushSync()
    const hovered_at = () =>
      state.hovered_point && [state.hovered_point.series_idx, state.hovered_point.point_idx]
    const walk = [`ArrowLeft`, `ArrowRight`, `ArrowRight`, `End`, `Home`].map((key) => {
      keys.press(key)
      return hovered_at()
    })
    // oxfmt-ignore
    expect(walk).toStrictEqual([[1, 0], [0, 0], [0, 1], [1, 0], [0, 0]])
    expect(keys.message).toBe(`A point 1: 1, 1, 1`)
    expect(on_point_hover).toHaveBeenLastCalledWith(
      expect.objectContaining({ series_idx: 0, x: 1, z: 1 }),
    )
    expect(document.querySelector(`.plot-tooltip`)).not.toBeNull()
    expect(keys.press(`Enter`)).toBe(true)
    expect(on_point_click.mock.calls).toStrictEqual(
      clickable ? [[expect.objectContaining({ series_idx: 0, x: 1 })]] : [],
    )
    expect(document.querySelector(`.plot-tooltip.pinned`) !== null).toBe(!clickable)
    expect([`Escape`, `Escape`, `a`].map((key) => keys.press(key))).toStrictEqual(escapes)
    expect(document.querySelector(`.plot-tooltip`)).toBeNull()
    expect(state.hovered_point).toBeNull()
    expect(on_point_hover).toHaveBeenLastCalledWith(null)
    const cast = vi.spyOn(Raycaster.prototype, `intersectObjects`)
    const point_at = (instanceId: number, events: string[], pointerType: string) => {
      cast.mockImplementation(([object]) => [
        { object, instanceId, distance: 1, point: new Vector3() },
      ])
      for (const type of events) dom.dispatchEvent(new PointerEvent(type, { pointerType }))
      flushSync()
    }
    // the walk steps on from the marker the mouse hovers
    point_at(1, [`pointermove`], `mouse`)
    keys.press(`ArrowRight`)
    expect(hovered_at()).toStrictEqual([1, 0])
    point_at(0, [`pointerdown`, `click`], `touch`)
    expect(document.querySelector(`.plot-tooltip.pinned`) !== null).toBe(!clickable)
    expect(on_point_click).toHaveBeenCalledTimes(clickable ? 2 : 0)
  },
)

test(`ScatterPlot3DScene tweens marker position, size and colour by point identity`, async () => {
  // Svelte and Threlte read the faked clock; frames only run via render_frame
  vi.useFakeTimers({ toFake: [`performance`] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const linear = (frac: number) => frac
  const state = $state<{
    series: DataSeries3D[]
    point_tween: InstanceTween
    display: DisplayConfig3D
    hovered_point: InternalPoint3D | null
  }>({
    series: [{ x: [1, 2], y: [1, 1], z: [1, 1], point_style: { fill: `#000000`, radius: 2 } }],
    point_tween: { duration: 600, easing: linear },
    display: { show_axes: false },
    hovered_point: null,
  })
  const { scene, render_frame, unmount_scene } = mount_scene((anchor) =>
    ScatterPlot3DScene(anchor, bind_props({ ranges: box_ranges, gizmo: false }, state)),
  )
  flushSync()
  const set_xs = (xs: number[], grey: number, radius: number) => {
    const ones = xs.map(() => 1)
    const fill = grey ? `#ffffff` : `#000000`
    state.series = [{ x: xs, y: ones, z: ones, point_style: { fill, radius } }]
    flushSync()
  }
  const advance = (ms: number) => {
    vi.advanceTimersByTime(ms)
    render_frame()
    flushSync() // instance buffers redraw reactively off the clock's frame counter
  }
  const instanced = (shadow: boolean) =>
    find_objects(scene, InstancedMesh).filter(
      (mesh) => mesh.material instanceof MeshBasicMaterial === shadow,
    )
  // [scene x, y, z, radius, linear r, g, b] of one drawn instance
  const marker = (idx: number, shadow = false) => {
    const [mesh, ...stale] = instanced(shadow)
    expect(stale).toHaveLength(0)
    expect(idx).toBeLessThan(mesh.count)
    const matrix = new Matrix4()
    mesh.getMatrixAt(idx, matrix)
    const color = new Color()
    mesh.getColorAt(idx, color)
    const [scale, , , , , , , , , , , , pos_x, pos_y, pos_z] = matrix.elements
    // linear colour as stored: three's linear-to-sRGB readback is approximate (1e-5 at grey)
    return [pos_x, pos_y, pos_z, scale, ...color.toArray()]
  }
  // A tween state as the clock holds it in f32: scene x, y, z, radius, sRGB grey level
  const packed = (data_x: number, size: number, grey: number) =>
    [normalize_to_scene(data_x, [0, 4], 10), -1.25, 2.5, size * 0.05, grey].map(Math.fround)
  const lerp = (from: number[], to: number[], frac: number) =>
    from.map((value, idx) => Math.fround(value + (to[idx] - value) * frac))
  // What the instance buffers hold for a tween state: geometry as is, colour in linear f32
  const drawn = ([pos_x, pos_y, pos_z, radius, grey]: number[]) => {
    const level = Math.fround(new Color().setRGB(grey, grey, grey, SRGBColorSpace).r)
    return [pos_x, pos_y, pos_z, radius, level, level, level]
  }
  const shadow_of = ([pos_x, , pos_z, radius, grey]: number[]) =>
    drawn([pos_x, -2.5, pos_z, radius * 0.5, grey])
  const halo = () =>
    find_objects(scene, Mesh).findLast(
      (mesh) => !Array.isArray(mesh.material) && !mesh.material.depthTest,
    )
  onTestFinished(unmount_scene)
  // inside the settle window a change snaps, as the plot is still appearing
  set_xs([1, 3], 0, 2)
  expect(marker(1)).toStrictEqual(drawn(packed(3, 2, 0)))
  expect([render_frame(), render_frame()]).toStrictEqual([true, false])
  vi.advanceTimersByTime(SETTLE_MS)
  state.hovered_point = { x: 3, y: 1, z: 1, series_idx: 0, point_idx: 1 }
  // x=9 leaves the range, so instance 0 is now the old point 1 and instance 1 is new: the
  // survivor starts where it was drawn, the newcomer appears at its target
  set_xs([9, 4, 1], 1, 6)
  const [start, end, newcomer] = [packed(3, 2, 0), packed(4, 6, 1), packed(1, 6, 1)]
  expect([marker(0), marker(1)]).toStrictEqual([drawn(start), drawn(newcomer)])
  // the tooltip paint follows the marker's colour, not its tween frames
  const paint_calls = vi.mocked(tooltip_paint).mock.calls.length
  advance(300)
  // linear easing at half time: geometry halfway in scene units, colour halfway in sRGB
  const half = lerp(start, end, 0.5)
  expect(marker(0)).toStrictEqual(drawn(half))
  expect(document.querySelector(`.plot-tooltip`)).not.toBeNull()
  // the hover halo rides on the moving marker the raycast hits, not on its target
  expect(halo()?.position.toArray()).toStrictEqual(half.slice(0, 3))
  expect(halo()?.scale.x).toBe(hover_halo_radius(half[3]))
  // shadows switched on mid-flight join the same clock, flattened onto the floor
  state.display = { show_axes: false, projections: { xy: true } }
  flushSync()
  expect(marker(0, true)).toStrictEqual(shadow_of(half))
  expect(instanced(true)[0].geometry).toBe(instanced(false)[0].geometry)
  for (const mesh of [...instanced(false), ...instanced(true)]) expect_three_bounds(mesh)
  // a display toggle leaving the shadow plane put rewrites none of its buffers
  const shadow_rewrites = vi.spyOn(instanced(true)[0], `computeBoundingSphere`)
  state.display = { ...state.display, show_grid: false }
  flushSync()
  expect(shadow_rewrites).not.toHaveBeenCalled()
  // reassigning equal data keeps the running tween going instead of restarting it
  set_xs([9, 4, 1], 1, 6)
  advance(150)
  const three_quarters = lerp(start, end, 0.75)
  expect(marker(0)).toStrictEqual(drawn(three_quarters))
  expect(vi.mocked(tooltip_paint).mock.calls).toHaveLength(paint_calls)
  expect(marker(0, true)).toStrictEqual(shadow_of(three_quarters))
  // retargeting mid-flight starts from the drawn state; growing adds a snapped instance
  set_xs([9, 0, 1, 2], 0, 2)
  const [back, recolored] = [packed(0, 2, 0), packed(1, 2, 0)]
  expect([0, 1, 2].map((idx) => marker(idx))).toStrictEqual(
    [three_quarters, newcomer, packed(2, 2, 0)].map(drawn),
  )
  advance(300)
  const retargeted = lerp(three_quarters, back, 0.5)
  expect([marker(0), marker(1)]).toStrictEqual(
    [retargeted, lerp(newcomer, recolored, 0.5)].map(drawn),
  )
  // shrinking mid-flight keeps the survivor where it is drawn
  set_xs([9, 0], 0, 2)
  expect(instanced(false)[0].count).toBe(1)
  expect(marker(0)).toStrictEqual(drawn(retargeted))
  advance(600)
  expect(marker(0)).toStrictEqual(drawn(back))
  expect(halo()?.position.toArray()).toStrictEqual(back.slice(0, 3))
  expect(Array.from({ length: 3 }, render_frame)).toStrictEqual([true, false, false])
  // `delay` holds the start state before the tween runs
  state.point_tween = { duration: 600, delay: 100, easing: linear }
  set_xs([9, 2], 0, 2)
  advance(100)
  expect(marker(0)).toStrictEqual(drawn(back))
  advance(300)
  const delayed_half = lerp(back, packed(2, 2, 0), 0.5)
  expect(marker(0)).toStrictEqual(drawn(delayed_half))
  // `{ duration: 0 }` opts out
  state.point_tween = { duration: 0 }
  set_xs([9, 3], 0, 2)
  expect(marker(0)).toStrictEqual(drawn(packed(3, 2, 0)))
  expect([render_frame(), render_frame()]).toStrictEqual([true, false])
  // NaN colour/size values keep the series fill and radius (a NaN radius made the bounding
  // sphere NaN, so raycasting missed every marker)
  const [series] = state.series
  state.series = [{ ...series, color_values: [NaN, NaN], size_values: [NaN, NaN] }]
  flushSync()
  expect(marker(0)).toStrictEqual(drawn(packed(3, 2, 0)))
  expect(Number.isFinite(instanced(false)[0].boundingSphere?.radius)).toBe(true)
  // so do plots past 20k markers, too many to rewrite every frame
  state.point_tween = { duration: 600 }
  set_xs([9, 0, ...Array(20_000).fill(1)], 0, 2)
  expect(marker(0)).toStrictEqual(drawn(packed(0, 2, 0)))
  expect(instanced(true)[0].geometry).toMatchObject({
    parameters: { widthSegments: 8, heightSegments: 8 },
  })
  // and so does reduce motion, whatever point_tween asks for
  stub_reduced_motion(() => true)
  set_xs([9, 1], 0, 2)
  expect(marker(0)).toStrictEqual(drawn(packed(1, 2, 0)))
  expect(instanced(true)[0].geometry).toBe(instanced(false)[0].geometry)
})

test(`srgb_parser draws an unparsable colour white instead of the previous one`, () => {
  const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
  const [red, white] = [
    { r: 1, g: 0, b: 0 },
    { r: 1, g: 1, b: 1 },
  ]
  const colors = [`#ff0000`, `var(--accent)`, `#ff0000`, `var(--accent)`]
  // as stored in the f32 packed layout (the sRGB round trip leaves 1 - 1e-16)
  const packed = colors
    .map(srgb_parser())
    .map(({ r, g, b }) => ({ r: Math.fround(r), g: Math.fround(g), b: Math.fround(b) }))
  expect(packed).toStrictEqual([red, white, red, white])
  expect(warn).toHaveBeenCalledOnce() // each distinct colour is parsed once
})

describe(`ScatterPlot3D smoke tests`, () => {
  let container: HTMLDivElement
  let mounted_component: ReturnType<typeof mount> | null = null

  beforeEach(() => {
    container = document.createElement(`div`)
    document.body.append(container)
    // Suppress WebGL warnings in jsdom environment
    vi.spyOn(console, `warn`).mockImplementation(() => {})
    vi.spyOn(console, `error`).mockImplementation(() => {})
  })

  afterEach(async () => {
    if (mounted_component) {
      await unmount(mounted_component)
      mounted_component = null
    }
  })

  const mount_plot = async (props: ComponentProps<typeof ScatterPlot3D>): Promise<void> => {
    mounted_component = mount(ScatterPlot3D, { target: container, props })
    await tick()
  }

  test(`exports a PNG of the scene and the visible points as CSV and JSON`, async () => {
    const on_export = vi.fn()
    const color_values = [5, 4, 3, 2, 1]
    const series = [
      { ...basic_series, color_values },
      { ...basic_series, label: `Hidden`, visible: false },
    ]
    const plot = await mount_sized(
      ScatterPlot3D,
      { series, on_export },
      { selector: `.scatter-3d` },
    )
    expect_shortcuts_in_pane(plot, `.scatter-3d-controls-pane`, [`viewer`, `camera`])
    const result = await export_via_pane(on_export, `CSV`, plot)
    expect(result.offered).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `CSV`, `JSON`])
    expect(result.filename).toBe(`scatter3d.csv`)
    expect(String(result.data).split(`\n`)).toStrictEqual([
      `series,x,y,color_value,size_value,z`,
      ...Array.from(
        basic_series.x,
        (x, idx) =>
          `Test Series,${x},${basic_series.y[idx]},${color_values[idx]},,${basic_series.z[idx]}`,
      ),
    ])
    on_export.mockClear()
    const json = await export_via_pane(on_export, `JSON`, plot)
    expect(json.filename).toBe(`scatter3d.json`)
    expect(JSON.parse(String(json.data))).toStrictEqual(
      Array.from(basic_series.x, (x, idx) => ({
        series: `Test Series`,
        x,
        y: basic_series.y[idx],
        z: basic_series.z[idx],
        color_value: color_values[idx],
      })),
    )
    // the whole plot is the figure: the scene canvas under its HTML color bar and legend
    on_export.mockClear()
    const png = await export_via_pane(on_export, `PNG`, plot)
    expect(png.data).toBeInstanceOf(Blob)
    expect(export_figure).toHaveBeenCalledExactlyOnceWith(plot, {
      format: `png`,
      dpi: expect.any(Number),
      background: undefined, // transparent unless the pane asks for the page's
    })
  })

  test.each([
    [{}, `3D scatter plot of Energy, Y and Z`],
    [{ 'aria-label': `Custom` }, `Custom`],
  ])(`labels its root as a focusable application: %j`, async (props, label) => {
    const onkeydown = vi.fn()
    await mount_plot({
      series: [basic_series],
      x_axis: { label: `Energy` },
      onkeydown,
      ...props,
    })
    const root = query(container, `.scatter-3d`)
    const attrs = [`role`, `aria-label`].map((attr) => root.getAttribute(attr))
    expect([...attrs, root.tabIndex]).toStrictEqual([`application`, label, 0])
    // a caller's own key handler still runs next to the marker cursor
    root.dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowRight`, bubbles: true }))
    expect(onkeydown).toHaveBeenCalledOnce()
  })

  test(`page initializes without query access during prerendering`, async () => {
    mounted_component = mount(ScatterTestPage, { target: container })
    await tick()
    expect(container.querySelector(`#test-scatter-3d`)).toBeInstanceOf(HTMLElement)
  })

  // oxfmt-ignore
  test.each<[string, ComponentProps<typeof ScatterPlot3D>]>([
    [`empty series`, { series: [] }],
    [`open controls`, { series: [basic_series], controls_open: true }],
    [`surface-only plot without series`, { series: [], surfaces: [grid_surface] }],
  ])(`mounts with %s`, async (_desc, props) => {
    await mount_plot(props)
    // a 3D scene's background is the shared tinted well, not a 2D plot's transparent one
    expect(query(container, `.scatter-3d`).getAttribute(`style`)).toContain(
      `--chart-shell-bg: var(--scatter3d-bg, var(--scene-bg));`,
    )
    const pane = query(container, `.draggable-pane:not(.export-pane)`)
    expect(pane.style.display).toBe(props.controls_open ? `grid` : `none`)
  })

  // the scene maps axes linearly, so an untyped caller's log axis would draw silently linear
  // oxfmt-ignore
  test.each<[string, ComponentProps<typeof ScatterPlot3D>, string]>([
    [`misaligned 3D coordinates`, { series: [{ id: `points`, x: [1, 2, 3], y: [1, 2], z: [1, 2, 3, 4] }] }, `Series "points": aligned arrays must have equal lengths, got x=3, y=2, z=4`],
    [`non-linear axis scale types`, { series: [basic_series], z_axis: { scale_type: `log` as never } }, `ScatterPlot3D axes are linear, got scale_type [null,null,"log"]`],
  ])(`rejects %s`, (_desc, props, message) => {
    expect(() => {
      mounted_component = mount(ScatterPlot3D, { target: container, props })
      flushSync()
    }).toThrow(message)
    mounted_component = null
  })

  const multi_series = [basic_series, { ...basic_series, label: `Other` }]
  const color_series = { ...basic_series, color_values: [0, 1, 2, 3, 4] }
  // oxfmt-ignore
  test.each<[string, ComponentProps<typeof ScatterPlot3D>, `.legend` | `.colorbar`, boolean]>([
    [`auto hides a single series`, { series: [basic_series] }, `.legend`, false],
    [`explicit true forces a one-series legend`, { series: [basic_series], show_legend: true }, `.legend`, true],
    [`legend=null overrides show_legend=true`, { series: multi_series, show_legend: true, legend: null }, `.legend`, false],
    [`auto shows multiple series`, { series: multi_series }, `.legend`, true],
    [`color values`, { series: [color_series] }, `.colorbar`, true],
    [`no color values`, { series: [basic_series] }, `.colorbar`, false],
    [`color bar disabled`, { series: [color_series], color_bar: null }, `.colorbar`, false],
  ])(`%s: renders %s = %s`, async (_desc, props, selector, expected) => {
    await mount_plot(props)
    expect(Boolean(container.querySelector(selector))).toBe(expected)
  })

  // A caller's wrapper_style must append to the corner placement, not replace it
  test(`color bar keeps its corner placement when the caller styles it`, async () => {
    await mount_plot({
      series: [color_series],
      color_bar: { wrapper_style: `opacity: 0.5`, style: `border: 1px solid red` },
    })
    // `style` rides the same root element, so it must survive the corner placement too
    const style = query(container, `.colorbar`).getAttribute(`style`)
    const rules = [
      `position: absolute`,
      `left: var(--inset)`,
      `opacity: 0.5`,
      `border: 1px solid red`,
    ]
    for (const rule of rules) expect(style).toContain(rule)
  })

  test(`legend click hides the series and writes bound hidden_series`, async () => {
    const click_first_item = () => {
      const first_item = query(container, `.legend-item`)
      first_item.click()
      flushSync()
      return first_item
    }
    // unbound: the component owns visibility and greys out the legend entry
    const [on_toggle, on_double_click, on_group_toggle] = [vi.fn(), vi.fn(), vi.fn()]
    await mount_plot({
      series: multi_series.map((srs) => ({ ...srs, legend_group: `Group` })),
      legend: { on_toggle, on_double_click, on_group_toggle },
    })
    expect(click_first_item().classList.contains(`is-hidden`)).toBe(true)
    expect(on_toggle).toHaveBeenCalledExactlyOnceWith(0)
    query(container, `.legend-item`).dispatchEvent(
      new MouseEvent(`dblclick`, { bubbles: true }),
    )
    flushSync()
    expect(on_double_click).toHaveBeenCalledExactlyOnceWith(0)
    expect(query(container, `.legend-item`).classList.contains(`is-hidden`)).toBe(false)
    const group = query(container, `.legend-group-header .group-label`)
    for (const hidden_count of [0, 2]) {
      group.click()
      flushSync()
      expect(container.querySelectorAll(`.legend-item.is-hidden`)).toHaveLength(hidden_count)
    }
    expect(on_group_toggle).toHaveBeenCalledTimes(2)
    expect(on_group_toggle).toHaveBeenLastCalledWith(`Group`, [0, 1])
    // original series objects are replaced, never mutated
    expect(multi_series[0].visible).toBeUndefined()
    if (mounted_component) await unmount(mounted_component)
    // Bound: the toggle writes hidden IDs (plain state here, so
    // the DOM can't re-render from it - that path is covered above)
    const state = { series: multi_series, hidden_series: [] as (string | number)[] }
    const on_bound_toggle = () => expect(state.hidden_series).toStrictEqual([0])
    await mount_plot(bind_props({ legend: { on_toggle: on_bound_toggle } }, state))
    click_first_item()
    expect(state.series).toBe(multi_series)
    expect(state.hidden_series).toStrictEqual([0])
  })

  test(`legend-hidden series stays hidden across one-way series replacement until the parent changes hidden_series`, async () => {
    const make_series = (first_extra: Partial<DataSeries3D> = {}): DataSeries3D[] => [
      { ...basic_series, id: `a`, ...first_extra },
      { ...basic_series, id: `b`, label: `Other` },
    ]
    const state = $state<{
      series: DataSeries3D[]
      hidden_series?: readonly (string | number)[]
    }>({ series: make_series() })
    // getter-only prop: one-way, so the component cannot write back into the parent
    await mount_plot({
      get series() {
        return state.series
      },
      get hidden_series() {
        return state.hidden_series
      },
      set hidden_series(value) {
        state.hidden_series = value
      },
    })
    const first_hidden = () =>
      container.querySelector<HTMLElement>(`.legend-item`)?.classList.contains(`is-hidden`)
    // the legend renders once the threlte canvas has mounted, so poll rather than flush
    await vi.waitFor(() => expect(container.querySelector(`.legend-item`)).not.toBeNull())
    container.querySelector<HTMLElement>(`.legend-item`)?.click()
    await vi.waitFor(() => expect(first_hidden()).toBe(true))
    expect(state.series[0].visible).toBeUndefined()
    // parent rebuilds the array (anywidget trait sync, notebook re-render, ...)
    state.series = make_series()
    flushSync()
    await vi.waitFor(() => expect(first_hidden()).toBe(true))
    // The host explicitly controls visibility without rewriting data.
    state.hidden_series = []
    flushSync()
    await vi.waitFor(() => expect(first_hidden()).toBe(false))
  })

  test(`browser exit updates the fullscreen binding`, async () => {
    mock_fullscreen()
    const state = { fullscreen: true }
    await mount_plot(bind_props({ series: [basic_series] }, state))
    expect(container.querySelector(`.scatter-3d.fullscreen`)).not.toBeNull()
    await document.exitFullscreen()
    flushSync()
    expect(state.fullscreen).toBe(false)
  })

  const type_into = (input: HTMLInputElement, value: string) => {
    set_input(input, value)
    flushSync()
  }
  const click_titled = (title: string) => {
    query<HTMLButtonElement>(container, `button[title="${title}"]`).click()
    flushSync()
  }

  // Each surface extends beyond the scatter samples, so controls must include its bounds.
  test.each([
    { name: `scatter`, max_value: 5.5, surface: undefined },
    ...[grid_surface, parametric_surface, triangulated_surface].map((surface) => ({
      name: surface.type,
      max_value: 12,
      surface,
    })),
  ])(
    `$name controls preserve default display and independently automatic axis bounds`,
    async ({ surface, max_value }) => {
      const controls_state = $state<{ display: DisplayConfig3D; x_axis: AxisConfig3D }>({
        display: {},
        x_axis: { label: `X`, range: [0.25, null] },
      })
      const scans = vi.spyOn(scene_coords, `get_3d_auto_ranges`)
      mounted_component = mount(ScatterPlot3D, {
        target: container,
        props: bind_props(
          { series: [basic_series], surfaces: surface ? [surface] : [], controls_open: true },
          controls_state,
        ),
      })
      await tick()
      // one data scan: no surface here spans the plot's x/y, which alone needs a second pass
      expect(scans).toHaveBeenCalledOnce()
      const show_axes = query<HTMLInputElement>(container, `input[type="checkbox"]`)
      const x_min = query<HTMLInputElement>(container, `[aria-label="X min"]`)
      const x_max = query<HTMLInputElement>(container, `[aria-label="X max"]`)
      expect(show_axes.checked).toBe(true)
      expect(x_min.value).toBe(`0.25`)
      expect(x_max.value).toBe(``)
      expect(Number(x_max.placeholder)).toBe(max_value)
      show_axes.click()
      type_into(x_min, `2`)
      expect(controls_state.display).toStrictEqual({ show_axes: false })
      controls_state.display.projections = { xy: true }
      controls_state.display.projection_opacity = 0.7
      controls_state.display.projection_scale = 0.9
      flushSync()
      click_titled(`Reset projections to defaults`)
      expect(controls_state.display).toStrictEqual({
        show_axes: false,
        projections: { xy: false, xz: false, yz: false },
        projection_opacity: 0.3,
        projection_scale: 0.5,
      })
      click_titled(`Reset display to defaults`)
      expect(controls_state.display).toMatchObject({
        show_axes: true,
        show_grid: true,
        show_axis_labels: true,
        show_bounding_box: false,
        projection_opacity: 0.3,
        projection_scale: 0.5,
      })
      for (const title of [`Reset projections to defaults`, `Reset display to defaults`])
        expect(container.querySelector(`button[title="${title}"]`)).toBeNull()
      expect(controls_state.x_axis).toStrictEqual({ label: `X`, range: [2, null] })
      // Manual edits preserve an automatic opposite bound, exact small values, and clearing.
      for (const [value, expected] of [
        [`0.00000001`, 1e-8],
        [``, null],
      ] as const) {
        type_into(x_min, value)
        expect(controls_state.x_axis.range).toStrictEqual([expected, null])
        expect(x_min.value).toBe(expected === null ? `` : String(expected))
      }
      type_into(x_max, `7`)
      expect(controls_state.x_axis.range).toStrictEqual([null, 7])
      // a label keystroke keeps the ranges, so no data is re-scanned
      scans.mockClear()
      type_into(query<HTMLInputElement>(container, `[aria-label="X label"]`), `Energy`)
      expect(controls_state.x_axis.label).toBe(`Energy`)
      expect(scans).not.toHaveBeenCalled()
      click_titled(`Restore axes to initial values`)
      expect(controls_state.x_axis).toStrictEqual({ label: `X`, range: [0.25, null] })
      expect(x_min.value).toBe(`0.25`)
      expect(
        container.querySelector(`button[title="Restore axes to initial values"]`),
      ).toBeNull()
    },
  )

  // The standalone controls are exported from #lib/plot, so their prop names are public API:
  // controls_open/show_controls like every other *Controls, not DraggablePane's `open`.
  test(`standalone controls expose show_controls and a two-way controls_open`, async () => {
    const controls_state = { controls_open: true }
    mounted_component = mount(ScatterPlot3DControls, {
      target: container,
      props: bind_props(
        {
          auto_ranges: { x: [0, 5] as Vec2, y: [0, 10] as Vec2, z: [0, 3] as Vec2 },
          toggle_props: { 'data-testid': `scatter-3d-toggle` },
          pane_props: { 'data-testid': `scatter-3d-pane` },
        },
        controls_state,
      ),
    })
    await tick()
    await expect_plot_controls(container, controls_state, `scatter-3d`)
    await unmount(mounted_component)
    const props = { show_controls: false }
    mounted_component = mount(ScatterPlot3DControls, { target: container, props })
    await tick()
    expect(container.querySelector(`.draggable-pane`)).toBeNull()
  })
})

describe(`scene coordinates`, () => {
  test(`filters large triangulated surfaces and includes their bounds, skipping hidden series`, () => {
    const count = 200_000 // spreading these into push() exceeds the JS argument limit
    const points = Array.from({ length: count }, (_, idx) => ({ x: idx, y: -idx, z: 2 * idx }))
    points.push({ x: NaN, y: 1, z: 0 }, { x: 1, y: Infinity, z: 0 })
    Object.freeze(points)
    const sampled = sample_surface({ type: `triangulated`, points })
    expect(sampled).toHaveLength(count)
    expect(sampled).not.toBe(points)
    expect(sampled[0]).toBe(points[0])
    expect(sampled.at(-1)).toBe(points[count - 1])
    expect(points).toHaveLength(count + 2)
    // a legend-hidden series draws nothing, and neither does a point missing a coordinate,
    // so they must not widen the axes either
    const hidden = { x: [1e9], y: [1e9], z: [1e9], visible: false }
    const partial = { x: [0, 1e9], y: [0, 1e9], z: [0, NaN] }
    const expected = { x: [0, 220_000], y: [-220_000, 20_000], z: [0, 450_000] }
    expect(get_3d_auto_ranges([basic_series, hidden, partial], sampled)).toStrictEqual(
      expected,
    )
    // zero-span extents get nice padding; a sample missing a coordinate is skipped whole
    // oxfmt-ignore
    const degen = [{ x: -0, y: 2, z: 2 }, { x: 0, y: 2, z: 2 }, { x: 50, y: NaN, z: 9 }]
    expect(get_3d_auto_ranges([], degen)).toStrictEqual({
      x: [-1, 1],
      y: [1.8, 2.2],
      z: [1.8, 2.2],
    })
    expect(get_3d_auto_ranges([], [])).toStrictEqual({ x: [0, 1], y: [0, 1], z: [0, 1] })
  })

  test(`surface bounds sample the drawn vertex grid`, () => {
    const peak = (x_val: number, y_val: number) =>
      Math.exp(-((x_val - 0.37) ** 2 + (y_val - 0.37) ** 2) * 200)
    const surface: Surface3DConfig = { type: `grid`, resolution: 101, z_fn: peak }
    const samples = sample_surface(surface, { x: [0, 1], y: [0, 1] })
    expect(samples).toHaveLength(101 * 101)
    expect(Math.max(...samples.map(({ z }) => z))).toBeCloseTo(1, 12)
    // spanning the plot's x/y, it has nothing to add until those ranges are known
    expect(sample_surface(surface)).toStrictEqual([])
  })

  // oxfmt-ignore
  test.each<[[number | null, number | null] | undefined, [number, number]]>([
    [undefined, [0, 100]],
    [[20, 80], [20, 80]],
    [[null, 80], [0, 80]],
    [[20, null], [20, 100]],
    [[null, null], [0, 100]],
  ])(`span_or(%j) fills nullish bounds from the range`, (span, expected) => {
    expect(span_or(span, [0, 100])).toStrictEqual(expected)
  })

  test.each([
    [0, 10],
    [5, 0],
    [10, -10],
  ])(`normalize_to_scene centers %s in a [0, 10] range at %s`, (value, expected) => {
    expect(normalize_to_scene(value, [0, 10], 20)).toBeCloseTo(-expected)
    expect(normalize_to_scene(value, [3, 3], 20)).toBe(0) // degenerate range collapses
  })
})
