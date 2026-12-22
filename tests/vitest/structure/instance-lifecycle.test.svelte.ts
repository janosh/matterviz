import { format_num } from 'svelte-widgets/format'
import { IDENTITY_3X3, type Vec3 } from '#lib/math.ts'
import { dihedral_angle } from '#lib/structure/measure.ts'
import { AXIS_COLORS, default_element_colors } from '#lib/colors/index.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import { camera_flight_registry } from '#lib/scene/camera-flight.ts'
import { HOVER_SHELL_SCALE } from '#lib/scene/geometry.svelte.ts'
import { type CameraProjection, DEFAULTS } from '#lib/settings.ts'
import type {
  AnyStructure,
  BondOrder,
  BondPair,
  MeasureMode,
  Site,
  SiteTensorSettings,
  StructureBond,
} from '#lib/structure/index.ts'
import type { AtomPropertyColors } from '#lib/structure/atom-properties.ts'
import type { StructureCutaway } from '#lib/structure/cutaway.ts'
import { cutaway_planes, StructureCutawayGroup } from '#lib/structure/cutaway.ts'
import * as extras from '@threlte/extras'
import { AtomInstances } from '#lib/structure/atom-instances.ts'
import * as camera_fit from '#lib/structure/camera-fit.ts'
import { parse_magres } from '#lib/structure/parsers/magres.ts'
import { make_site, numeric_sites } from '#lib/structure/site.ts'
import * as tensor_module from '#lib/structure/site-tensors.ts'
import * as site_module from '#lib/structure/site.ts'
import * as polyhedra_module from '#lib/structure/polyhedra.ts'
import { get_center_of_mass } from '#lib/structure/index.ts'
import StructureScene from '#lib/structure/StructureScene.svelte'
import ArrowInstances from '#lib/structure/ArrowInstances.svelte'
import * as arrow_instances from '#lib/structure/arrow-instances.ts'
import { pack_arrows } from '#lib/structure/arrow-instances.ts'
import { ArrowMesh } from '#lib/structure/arrow-mesh.ts'
import { PartialAtoms } from '#lib/structure/partial-atoms.ts'
import Bond from '#lib/structure/Bond.svelte'
import * as bond_component from '#lib/structure/Bond.svelte'
import { BondMesh } from '#lib/structure/bond-mesh.ts'
import { TENSOR_AXIS_COLORS, TENSOR_SHELL_COLOR } from '#lib/structure/site-tensors.ts'
import {
  type BondColorMode,
  BOND_ORDER_COLORS,
  BondFrame,
  pack_bonds,
  prepare_bond_placements,
} from '#lib/structure/bond-rendering.ts'
import { cache_prepared_polyhedra, type Polyhedron } from '#lib/structure/polyhedra.ts'
import { merge_polyhedra_buffers } from '#lib/structure/polyhedra-render.ts'
import { css_to_linear_rgb } from '#lib/scene/colors.ts'
import type { ColorScale } from '#lib/plot/core/types.ts'
import * as d3_sc from 'd3-scale-chromatic'
import { colors } from '#lib/state.svelte.ts'
import { create_numeric_md_frame, FrameView } from '#lib/trajectory/frame.ts'
import { cache_prepared_bonds } from '#lib/structure/bonding.ts'
import InstancedAtoms from '#lib/structure/InstancedAtoms.svelte'
import MeasurementOverlays from '#lib/structure/MeasurementOverlays.svelte'
import { mount_scene } from '../scene/mount.ts'
import { bind_props, doc_query, mock_canvas_context } from '../setup.ts'
import {
  image_options,
  make_crystal,
  make_grid,
  make_srtio3,
  make_volume,
  read_maybe_gz,
} from '../test-fixtures.ts'
import { scene_registry } from '#lib/scene/capture.ts'
import { scene_renders } from '#lib/scene/lighting.ts'
import { DEFAULT_ISOSURFACE_SETTINGS, type IsosurfaceSettings } from '#lib/isosurface/types.ts'
import { get_pbc_image_sites } from '#lib/structure/pbc.ts'
import type { Component, ComponentProps } from 'svelte'
import { createRawSnippet, flushSync, untrack } from 'svelte'
import {
  Box3,
  Color,
  InstancedBufferAttribute,
  InstancedMesh,
  Line,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Raycaster,
  SphereGeometry,
  TubeGeometry,
  Vector3,
} from 'three/webgpu'
import { LineSegments2 } from 'three/examples/jsm/lines/webgpu/LineSegments2.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { SvelteSet } from 'svelte/reactivity'
import { afterEach, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { flush_set } from './session-harness.svelte.ts'

// every vi.spyOn below is restored here
afterEach(() => vi.restoreAllMocks())

// Spy on Threlte's interactivity() and return a getter for the scene's interactivity state
const spy_interactivity = () => {
  const capture = vi.spyOn(extras, `interactivity`)
  return () => {
    const captured = capture.mock.results[0]
    if (captured?.type !== `return`) throw new Error(`Missing scene interactivity`)
    return captured.value
  }
}
// happy-dom has no layout to turn client coordinates into a ray: cast one straight down (-z)
// through world (x, y), dispatch `events` on the scene's target there and flush
const pointer_at = (
  scene_interactivity: ReturnType<typeof extras.interactivity>,
  x_coord: number,
  y_coord = 0,
  events = [`pointerdown`, `click`],
  init: MouseEventInit = {},
): void => {
  scene_interactivity.compute = (_event, { raycaster }) =>
    raycaster.set(new Vector3(x_coord, y_coord, 10), new Vector3(0, 0, -1))
  for (const type of events)
    scene_interactivity.target.current?.dispatchEvent(
      type.startsWith(`pointer`) ? new PointerEvent(type, init) : new MouseEvent(type, init),
    )
  flushSync()
}
const right_click = [`pointerdown`, `contextmenu`]
const menu_button = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>(`.bond-context-menu button`)].find(
    (button) => button.textContent?.trim() === label,
  )
// Carbon atoms along the x axis
const carbons_at = (...x_coords: number[]): Site[] =>
  x_coords.map((x_coord) => make_site(`C`, [0, 0, 0], [x_coord, 0, 0], `C`))
const lone_c = { sites: carbons_at(0) }
// A cubic cell of carbons at the given fractional coordinates
const carbon_crystal = (edge: number, ...abcs: Vec3[]) =>
  make_crystal(
    edge,
    abcs.map((abc): [string, Vec3] => [`C`, abc]),
  )
// Rock salt Na at the corner and Cl at the center of a 6 Å cube
const nacl = () =>
  make_crystal(6, [
    [`Na`, [0, 0, 0]],
    [`Cl`, [0.5, 0.5, 0.5]],
  ])
const md_frame = (coords: ArrayLike<number>, numbers: number[], frame_idx = 0) =>
  create_numeric_md_frame(
    new Float64Array(coords),
    new Uint8Array(numbers),
    undefined,
    undefined,
    frame_idx,
    {},
    [],
  )

// Measurement lines and bond tints: the plain cylinder meshes (lattice edges are instanced)
const measure_cylinders = (scene: Object3D): Mesh[] =>
  scene
    .getObjectsByProperty(`type`, `Mesh`)
    .filter(
      (mesh): mesh is Mesh =>
        mesh instanceof Mesh &&
        !(mesh instanceof InstancedMesh) &&
        mesh.geometry.type === `CylinderGeometry`,
    )

// Whole-atom slab through z = 0 of an identity cell
const whole_atom_cutaway = (): StructureCutaway => ({
  mode: `slab`,
  axis: 2,
  position: 0,
  thickness: 0.2,
  whole_atoms: true,
  cartesian_to_fractional: new Matrix4(),
})
const meshes_of = <Kind extends Object3D>(
  scene: Object3D,
  kind: new (...args: never[]) => Kind,
): Kind[] =>
  scene
    .getObjectsByProperty(`type`, `Mesh`)
    .filter((mesh): mesh is Kind => mesh instanceof kind)
const sphere_count = (scene: Object3D): number =>
  meshes_of(scene, AtomInstances).reduce((sum, mesh) => sum + mesh.count, 0)
// The merged polyhedra faces: the one plain vertex-colored mesh
const polyhedra_faces = (scene: Object3D): Mesh | undefined =>
  scene
    .getObjectsByProperty(`type`, `Mesh`)
    .find(
      (mesh): mesh is Mesh =>
        mesh instanceof Mesh &&
        ![AtomInstances, BondMesh, ArrowMesh].some((kind) => mesh instanceof kind) &&
        Boolean(mesh.geometry.getAttribute(`color`)),
    )
type SceneProps = Partial<ComponentProps<typeof StructureScene>>
// Mount a gizmo-free StructureScene (getters in props stay live, state keys bind two-way),
// flushed and unmounted after the test
const mount_structure = (props: SceneProps, state: SceneProps = {}) => {
  const mounted = mount_scene((anchor) =>
    StructureScene(anchor, bind_props(Object.assign(props, { gizmo: false }), state)),
  )
  onTestFinished(mounted.unmount_scene)
  flushSync()
  return mounted
}
// A lone carbon atom with its other props bound to `state`
const mount_carbon = (state: SceneProps) =>
  mount_structure({ structure: lone_c, show_bonds: `never`, show_polyhedra: `never` }, state)
// Both ends of every instanced bond cylinder
const bond_endpoints = (bond: BondMesh): number[][][] =>
  Array.from({ length: bond.count }, (_unused, bond_idx) =>
    [-1, 1].map((direction) =>
      [0, 1, 2].map(
        (axis) =>
          bond.centers.array[bond_idx * 3 + axis] +
          (direction * bond.deltas.array[bond_idx * 3 + axis]) / 2,
      ),
    ),
  )
// SiO4 tetrahedron: Si-O 1.62 A along the cube diagonals
const SIO4_ARM = 1.62 / Math.sqrt(3)
const SIO4_CORNERS: Vec3[] = [
  [SIO4_ARM, SIO4_ARM, SIO4_ARM],
  [SIO4_ARM, -SIO4_ARM, -SIO4_ARM],
  [-SIO4_ARM, SIO4_ARM, -SIO4_ARM],
  [-SIO4_ARM, -SIO4_ARM, SIO4_ARM],
]
const sio4 = (properties: Site[`properties`] = {}) => ({
  sites: [
    make_site(`Si`, [0, 0, 0], [0, 0, 0], `Si0`, properties),
    ...SIO4_CORNERS.map((xyz, idx) => make_site(`O`, [0, 0, 0], xyz, `O${idx}`, properties)),
  ],
})

test.each(
  ([`plane`, `slab`] as const).flatMap((mode) =>
    [false, true].flatMap((whole_atoms) =>
      [0.5, 1].map((occupancy) => ({ mode, whole_atoms, occupancy })),
    ),
  ),
)(
  `$mode cutaway selects whole atoms=$whole_atoms at occupancy=$occupancy while keeping visible surfaces pickable`,
  ({ mode, whole_atoms, occupancy }) => {
    const interactivity = spy_interactivity()
    const position = mode === `plane` ? 0.1 : 0
    const settings = { ...whole_atom_cutaway(), mode, position, whole_atoms }
    const carbon = (z_coord: number) =>
      make_site(`C`, [0, 0, 0], [0, 0, z_coord], `C`, {}, occupancy)
    const state = $state<SceneProps>({ structure: { sites: [carbon(0)] }, cutaway: undefined })
    mount_structure({ show_bonds: `never`, show_polyhedra: `never` }, state)
    const { interactiveObjects: targets } = interactivity()
    const ray = new Raycaster(new Vector3(-0.1, 0, 2), new Vector3(0, 0, -1))
    const hits = () => ray.intersectObjects(targets, true)
    expect(hits()[0]?.distance).toBeLessThan(2)
    flush_set(state, { cutaway: settings })
    // Center selection preserves the near sphere surface across the slab boundary.
    // Surface clipping instead exposes the vacancy cap at z=0 for partial occupancy.
    if (whole_atoms) expect(hits()[0]?.distance).toBeLessThan(2)
    else if (occupancy === 0.5) expect(hits()[0]?.distance).toBe(2)
    else expect(hits()).toEqual([])
    if (whole_atoms) {
      // Moving atoms must leave and reenter a fixed slice instead of reusing its old selection.
      for (const z_coord of [0.3, 0]) {
        flush_set(state, { structure: { sites: [carbon(z_coord)] } })
        if (z_coord) expect(hits()).toEqual([])
        else expect(hits()[0]?.distance).toBeLessThan(2)
      }
    }
    flush_set(state, { cutaway: { ...settings, position: -0.3 } })
    expect(hits()).toEqual([])
    // Disabling clipping restores the full-sphere target, including its pole-safe hover.
    flush_set(state, { cutaway: undefined })
    expect(hits()[0]?.distance).toBeLessThan(2)
  },
)

test.each(
  [false, true].flatMap((numeric) =>
    [false, true].flatMap((periodic) =>
      ([`always`, `never`] as const).map((show_bonds) => ({ numeric, periodic, show_bonds })),
    ),
  ),
)(
  `whole-atom cutaway completes moving coordination shells (numeric=$numeric, periodic=$periodic, bonds=$show_bonds)`,
  ({ numeric, periodic, show_bonds }) => {
    // oxfmt-ignore
    const vertices: Vec3[] = [[1, 0, 0.5], [-1, 0, 0.5], [0, 1, -0.5], [0, -1, -0.5]]
    const make_structure = (center_z: number, vertex_z = 0.5) => {
      const positions: Vec3[] = [
        [0, 0, center_z],
        ...vertices.map((position, idx) =>
          idx === 0 ? ([position[0], position[1], vertex_z] as Vec3) : position,
        ),
        [10, 0, 2],
        [11, 0, 2],
      ]
      if (periodic) positions[1] = [-3, 0, vertex_z]
      const next = numeric
        ? new FrameView().update(md_frame(positions.flat(), [32, 14, 14, 14, 14, 14, 14]))
            .structure
        : {
            sites: positions.map((position, idx) => {
              const element = idx ? `Si` : `Ge`
              return make_site(element, [0, 0, 0], position, `${element}${idx}`)
            }),
          }
      const pairs: BondPair[] = [1, 2, 3, 4].map((site_idx) => ({
        site_idx_1: 0,
        site_idx_2: site_idx,
        pos_1: positions[0],
        pos_2: positions[site_idx],
        bond_length: Math.hypot(
          ...positions[site_idx].map((value, axis) => value - positions[0][axis]),
        ),
      }))
      if (periodic) pairs[0] = { ...pairs[0], pos_2: [1, 0, vertex_z], cell_shift: [1, 0, 0] }
      pairs.push({
        site_idx_1: 5,
        site_idx_2: 6,
        pos_1: positions[5],
        pos_2: positions[6],
        bond_length: 1,
      })
      cache_prepared_bonds(
        next,
        `electroneg_ratio`,
        {},
        numeric ? new BondFrame(next, pack_bonds(pairs)) : pairs,
      )
      return next
    }
    let structure = $state.raw(make_structure(0))
    const { scene } = mount_structure({
      get structure() {
        return structure
      },
      cutaway: whole_atom_cutaway(),
      show_bonds,
      show_polyhedra: `always`,
      polyhedra_neighbor_mode: `bonded`,
      polyhedra_excluded_elements: [`Si`],
    })
    for (const [center_z, vertex_z] of [
      [0, 0.5],
      [0, 0.75],
      [0.25, 0.75],
      [0, 0.5],
    ]) {
      structure = make_structure(center_z, vertex_z)
      flushSync()
      const atoms = meshes_of(scene, AtomInstances)
      const [bond] = meshes_of(scene, BondMesh)
      const faces = polyhedra_faces(scene)
      if (center_z) {
        expect(atoms).toHaveLength(0)
        expect(bond).toBeUndefined()
        expect(faces).toBeUndefined()
        continue
      }
      const positions = atoms.flatMap((mesh) =>
        Array.from({ length: mesh.count }, (_unused, idx) => [
          mesh.positions.getX(idx),
          mesh.positions.getY(idx),
          mesh.positions.getZ(idx),
        ]),
      )
      expect(positions).toHaveLength(5)
      expect(positions).toEqual(
        expect.arrayContaining([[0, 0, 0], [1, 0, vertex_z], ...vertices.slice(1)]),
      )
      for (const mesh of atoms) expect(cutaway_planes(mesh)).toEqual([])
      if (!faces) throw new Error(`Missing complete polyhedron`)
      expect(cutaway_planes(faces)).toEqual([])
      expect(faces.geometry.getAttribute(`position`).count).toBe(12)
      if (show_bonds === `never`) expect(bond).toBeUndefined()
      else {
        if (!bond) throw new Error(`Missing complete bonds`)
        expect(bond.count).toBe(4)
        expect(cutaway_planes(bond)).toEqual([])
        for (const endpoint of bond_endpoints(bond).flat()) {
          expect(positions).toContainEqual(endpoint)
        }
      }
    }
  },
)

// Hover raycasts stay off while the camera moves or atoms are dragged, so tooltips don't flicker
test(`Scene disables hover raycasts while orbiting or dragging atoms`, () => {
  const interactivity = spy_interactivity()
  const state = $state({ camera_is_moving: false, dragging_atoms: false })
  mount_carbon(state)
  const { enabled } = interactivity()
  for (const [camera_is_moving, dragging_atoms, hover] of [
    [false, false, true],
    [false, true, false],
    [true, false, false],
    [false, false, true],
  ]) {
    Object.assign(state, { camera_is_moving, dragging_atoms })
    flushSync()
    expect(enabled.current, JSON.stringify(state)).toBe(hover)
  }
})

// Threlte hands the pointer event to every atom on the ray, nearest first, and the atom behind
// used to take the hover. A partial site resolves through its wedge group's instanceId. Touch
// has no hover: a tap (press, then click) shows the tooltip.
test.each([
  [10, 0, 1, [`pointermove`]],
  [-10, 1, 1, [`pointermove`]], // same ray from behind
  [10, 0, 0.5, [`pointermove`]],
  [-10, 1, 0.5, [`pointermove`]],
  [10, 0, 1, [`pointerdown`, `click`]],
  [-10, 1, 0.5, [`pointerdown`, `click`]],
])(
  `hover picks the front atom from z=%i (site %i, occu %s, %j)`,
  (origin_z, front_idx, occu, types) => {
    const interactivity = spy_interactivity()
    const hover = $state<SceneProps>({ hovered_idx: null })
    const sites = [0, -3].map((z_coord, idx) =>
      make_site(`C`, [0, 0, 0], [0, 0, z_coord], `C`, {}, idx ? 1 : occu),
    )
    mount_structure({ structure: { sites }, show_bonds: `never` }, hover)
    // happy-dom has no layout to turn client coordinates into a ray, so cast a fixed one
    const scene_interactivity = interactivity()
    scene_interactivity.compute = (_event, state) =>
      state.raycaster.set(
        new Vector3(0, 0, origin_z),
        new Vector3(0, 0, -origin_z).normalize(),
      )
    const pointerType = types.length > 1 ? `touch` : `mouse`
    for (const type of types)
      scene_interactivity.target.current?.dispatchEvent(
        new PointerEvent(type, { pointerType }),
      )
    flushSync()
    expect(hover.hovered_idx).toBe(front_idx)
    expect(document.querySelectorAll(`[role="tooltip"]`)).toHaveLength(1)
  },
)

// Arrows at the focused root walk atoms in site order from a hovered one, with its tooltip,
// and Enter selects; targets are listed per key press, not per atom rebuild.
test(`keyboard walks the atoms in site order and Enter selects`, () => {
  const state = $state<SceneProps>({ hovered_idx: null, selected_sites: [], atom_radius: 1 })
  const sites = ([`C`, `N`] as const).map((element, idx) =>
    make_site(element, [0, 0, 0], [2 * idx, 0, 0], element),
  )
  const { keys } = mount_structure({ structure: { sites }, show_bonds: `never` }, state)
  const image_checks = vi.spyOn(site_module, `is_image_site`)
  flush_set(state, { atom_radius: 0.5 })
  expect(image_checks).not.toHaveBeenCalled()
  expect([`ArrowRight`, `ArrowRight`].map((key) => keys.press(key))).toEqual([true, true])
  expect([state.hovered_idx, keys.message]).toEqual([1, `Site 2: N`])
  expect(document.querySelectorAll(`[role="tooltip"]`)).toHaveLength(1)
  keys.press(`Enter`)
  expect(state.selected_sites).toEqual([1])
  keys.press(`Escape`)
  expect(state.hovered_idx).toBeNull()
  expect(document.querySelector(`[role="tooltip"]`)).toBeNull()
  state.hovered_idx = 0 // the pointer's hover is where the walk picks up
  keys.press(`ArrowRight`)
  expect([state.hovered_idx, keys.message]).toEqual([1, `Site 2: N`])
})

// Lattice arrows start at (-1, -1, -1) of this 4 Å cube and span half their vector. The hover
// stays on the nearest arrow, not B farther along the ray or the atom behind, and B's late
// pointerleave (coming from B onto A) must not clear A's hover.
type Ray = [Vec3, Vec3] // origin, direction
// oxfmt-ignore
const [across_a_then_b, onto_a_past_atom, b_only]: Ray[] = [
  [[6.5, -5, -1], [-1.5, 1, 0]],
  [[0, -1, 10], [0, 0, -1]],
  [[10, 0, -1], [-1, 0, 0]],
]
test.each<[string, Ray[]]>([
  [`across A then B`, [across_a_then_b]],
  [`onto A past an atom`, [onto_a_past_atom]],
  [`from B onto A in front`, [b_only, across_a_then_b]],
])(`lattice arrow hover picks the front arrow (%s)`, async (_label, rays) => {
  const interactivity = spy_interactivity()
  const hover = $state<SceneProps>({ hovered_idx: null })
  const structure = make_crystal(4, [[`C`, [0, -0.25, -0.75]]])
  mount_structure({ structure, show_bonds: `never` }, hover).scene.updateMatrixWorld()
  const scene_interactivity = interactivity()
  for (const [move_idx, [origin, direction]] of rays.entries()) {
    scene_interactivity.compute = (_event, state) =>
      state.raycaster.set(new Vector3(...origin), new Vector3(...direction).normalize())
    // threlte drops moves under a quarter pixel and handles one per animation frame
    const move = new PointerEvent(`pointermove`)
    Object.defineProperty(move, `offsetX`, { value: move_idx })
    scene_interactivity.target.current?.dispatchEvent(move)
    await new Promise(requestAnimationFrame)
  }
  flushSync()
  expect(hover.hovered_idx).toBeNull()
  const tooltips = document.querySelectorAll(`[role="tooltip"]`)
  expect([...tooltips].map((tip) => tip.textContent?.replaceAll(/\s+/g, ` `).trim())).toEqual([
    `A = (4, 0, 0) Å`,
  ])
})

const c_n_site: Site = {
  ...make_site(`C`, [0, 0, 0], [0, 0, 0], `C`),
  species: ([`C`, `N`] as const).map((element) => ({ element, occu: 0.5 })),
}
// pymatgen mixed valence: one element listed per oxidation state
const fe_mixed_site: Site = {
  ...make_site(`Fe`, [0, 0, 0], [0, 0, 0], `Fe`),
  species: [2, 3].map((oxidation_state) => ({ element: `Fe`, occu: 0.5, oxidation_state })),
}
// Bi/Zr disorder stored as two half-occupied sites at one position: drawn as one wedged atom
const split_bi_zr = {
  sites: ([`Bi`, `Zr`] as const).map((element) =>
    make_site(element, [0, 0, 0], [0, 0, 0], element, {}, 0.5),
  ),
}
// oxfmt-ignore
test.each<[string, SceneProps, ElementSymbol[]]>([
  [`ordered site`, { structure: lone_c }, [`C`]],
  [`disordered site`, { structure: { sites: [c_n_site] } }, [`C`, `N`]],
  [`mixed-valence site`, { structure: { sites: [fe_mixed_site] } }, [`Fe`, `Fe`]],
  [`split two-site disorder`, { structure: split_bi_zr }, [`Bi`, `Zr`]],
  [`disordered site with one element hidden`, { structure: { sites: [c_n_site] }, hidden_elements: new Set([`N`]) }, [`C`, `N`]],
  [`property-coloured disordered site`, { structure: { sites: [c_n_site] }, property_colors: { colors: [`#fedcba`], values: [1] } }, [`C`, `N`]],
  [`atom colour field`, { structure: lone_c, atom_color_field: { dims: [1, 1, 1], colors: new Float32Array([1, 0, 0, 1]), pbc: [true, true, true], cartesian_to_fractional: new Matrix4() } }, [`C`]],
  [`translucent atoms`, { structure: lone_c, atom_opacity: 0.5 }, [`C`]],
])(`%s tooltip keeps the background neutral and colours the symbols`, (_label, props, symbols) => {
  const interactivity = spy_interactivity()
  mount_structure({ show_bonds: `never`, ...props }).scene.updateMatrixWorld()
  pointer_at(interactivity(), 0, 0, [`pointermove`])
  const tip = doc_query(`[role="tooltip"]`)
  expect(tip.style.backgroundColor).toBe(``)
  const keys = [...tip.querySelectorAll<HTMLElement>(`.elements .color-key`)]
  expect(keys.map((key) => key.style.getPropertyValue(`--key-color`))).toEqual(
    symbols.map((element) => default_element_colors[element]),
  )
  expect(tip.querySelector(`.color-key :is(.elem-name, .occupancy)`)).toBeNull()
})

test(`lattice vector tooltip retains the axis colour`, () => {
  const interactivity = spy_interactivity()
  // The A arrow crosses (0, -1) clear of the carbon at (2, 2, 2).
  const structure = make_crystal(4, [[`C`, [0.5, 0.5, 0.5]]])
  mount_structure({ structure, show_bonds: `never` }).scene.updateMatrixWorld()
  pointer_at(interactivity(), 0, -1, [`pointermove`])
  const { style } = doc_query(`[role="tooltip"]`)
  expect([style.backgroundColor, style.color]).toEqual([AXIS_COLORS[0][2], `black`])
})

const site_highlight = (scene: Object3D) =>
  meshes_of<Mesh>(scene, Mesh).find(
    (mesh) => !(mesh instanceof InstancedMesh) && mesh.geometry instanceof SphereGeometry,
  )

test.each([
  [`atom center`, undefined, 0],
  [`tensor tip`, { key: `efg`, scale: 0.125 }, 0.45],
] as const)(
  `hovering the %s highlights just the solid atom`,
  (_target, site_tensor, ray_x) => {
    const interactivity = spy_interactivity()
    const [site] = carbons_at(0)
    // The ray at x = 0.45 hits the tensor tip and misses the solid carbon sphere.
    // oxfmt-ignore
    site.properties = { efg: [[-4, 0, 0], [0, 1, 0], [0, 0, 3]] }
    const { scene } = mount_structure({
      show_bonds: `never`,
      structure: { sites: [site] },
      site_tensor,
    })
    scene.updateMatrixWorld()
    pointer_at(interactivity(), ray_x, 0, [`pointermove`])
    const [atoms] = meshes_of(scene, AtomInstances)
    const atom_matrix = new Matrix4()
    atoms.getMatrixAt(0, atom_matrix)
    const atom_scale = new Vector3().setFromMatrixScale(atom_matrix).x
    const shell = site_highlight(scene)
    // A solid foreground atom occludes the highlight behind it.
    expect(shell?.material).toMatchObject({ depthTest: true, depthWrite: false })
    // instance matrices are Float32 (eps 1.2e-7): the atom scale reads back to ~2e-8 relative
    expect(shell?.scale.x).toBeCloseTo(HOVER_SHELL_SCALE * atom_scale, 6)
  },
)

test.each([
  [`translucent`, {}, `distance`, 1],
  [`opaque`, { opacity: 1 }, `distance`, 0],
  [`rings only`, { opacity: 1, show_shell: false }, `distance`, 1],
  [`editing bonds`, {}, `edit-bonds`, 1],
] as const)(
  `picking an atom inside another site's shell (%s)`,
  (_, layer, measure_mode, idx) => {
    const interactivity = spy_interactivity()
    const state = $state<SceneProps>({ selected_sites: [] })
    const sites = [...tensor_atom(0, 1).sites, ...carbons_at(0.3)]
    mount_structure(
      {
        structure: { sites },
        show_bonds: `never`,
        site_tensor: { key: `efg`, ...layer },
        measure_mode,
      },
      state,
    )
    pointer_at(interactivity(), 0.3)
    expect(state.selected_sites).toEqual([idx])
  },
)

test(`dragging the depth cue strength while it is on keeps its depth points`, () => {
  mock_canvas_context({ getImageData: () => ({ data: new Uint8ClampedArray(4).fill(255) }) })
  // SceneLights measures each new depth_points array once, through Box3.setFromArray
  const set_from_array = vi.spyOn(Box3.prototype, `setFromArray`)
  const measured = () =>
    new Set(set_from_array.mock.calls.flat().filter((arr) => arr instanceof Float64Array))
  const state = $state<SceneProps>({ depth_cue: 0.3 })
  const { render_frame } = mount_carbon(state)
  render_frame()
  expect(measured().size).toBe(1)
  state.depth_cue = 0.6
  flushSync()
  render_frame()
  expect(measured().size).toBe(1)
})

test(`ambient_occlusion builds its render pipeline only while on`, () => {
  const state = $state<SceneProps>({ ambient_occlusion: false })
  const { scene } = mount_carbon(state)
  const built = () => scene_renders.has(scene)
  const steps = [built()]
  for (const ambient_occlusion of [true, false]) {
    state.ambient_occlusion = ambient_occlusion
    flushSync()
    steps.push(built())
  }
  expect(steps).toEqual([false, true, false])
})

// Clicks on atoms (and on bonds in edit-bonds delete mode) drive every selection path
test(`clicks drive measurement, edit-atoms and edit-bonds selections`, () => {
  const interactivity = spy_interactivity()
  const state = $state<SceneProps>({
    measure_mode: `distance`,
    bond_edit_mode: `add`,
    selected_sites: [],
    measured_sites: [],
    added_bonds: [],
  })
  const sites = carbons_at(0, 3, 6)
  // thin bonds, so an atom's cap rises above a delete-mode bond's (5x) hit cylinder
  mount_structure({ structure: { sites }, show_bonds: `never`, bond_thickness: 0.02 }, state)
  const scene_interactivity = interactivity()
  const click = (x_coord: number, init: MouseEventInit = {}) =>
    pointer_at(scene_interactivity, x_coord, 0, undefined, init)
  const shift = { shiftKey: true }
  for (const [mode, clicks, expected] of [
    [`distance`, [[0], [3], [0]], [[0], [0, 1], [1]]],
    [`edit-atoms`, [[0], [3], [6, shift], [3, shift], [6]], [[0], [1], [1, 2], [2], []]],
  ] as const) {
    Object.assign(state, { measure_mode: mode, selected_sites: [], measured_sites: [] })
    flushSync()
    for (const [idx, [x_coord, init]] of clicks.entries()) {
      click(x_coord, init)
      expect(state.selected_sites, `${mode} click ${idx}`).toEqual(expected[idx])
      expect(state.measured_sites).toEqual(expected[idx])
    }
  }
  // A picked pair becomes a bond and the picks clear; a delete-mode click removes it again
  flush_set(state, { measure_mode: `edit-bonds` })
  // middle- and right-button presses start orbit-controls dollies and pans: they pick nothing
  for (const button of [1, 2]) {
    pointer_at(scene_interactivity, 0, 0, [`pointerdown`], { button })
    expect(state.selected_sites, `button ${button}`).toEqual([])
  }
  click(0)
  expect(state.selected_sites).toEqual([0])
  click(3)
  expect(state.added_bonds).toMatchObject([{ site_idx_1: 0, site_idx_2: 1, order: 1 }])
  expect([state.selected_sites, state.measured_sites]).toEqual([[], []])
  // Right-clicking the bond opens its order menu, where only a primary press acts
  pointer_at(scene_interactivity, 1.5, 0, right_click, { button: 2 })
  menu_button(`Remove`)?.dispatchEvent(
    new PointerEvent(`pointerdown`, { bubbles: true, button: 2 }),
  )
  flushSync()
  expect(state.added_bonds).toHaveLength(1)
  menu_button(`Double`)?.dispatchEvent(new PointerEvent(`pointerdown`, { bubbles: true }))
  flushSync()
  expect(state.added_bonds).toMatchObject([{ site_idx_1: 0, site_idx_2: 1, order: 2 }])
  expect(document.querySelector(`.bond-context-menu`)).toBeNull()
  // keyboard and screen-reader activation is a bare click (detail 0), no pointer press
  pointer_at(scene_interactivity, 1.5, 0, right_click, { button: 2 })
  menu_button(`Triple`)?.click()
  flushSync()
  expect(state.added_bonds).toMatchObject([{ site_idx_1: 0, site_idx_2: 1, order: 3 }])
  flush_set(state, { bond_edit_mode: `delete` })
  pointer_at(scene_interactivity, 1.5, 0, [`pointerdown`], { button: 1 })
  expect(state.added_bonds).toHaveLength(1)
  click(1.5)
  expect(state.added_bonds).toEqual([])
  // in delete mode a bond outranks the atom in front of it, which ignores the click
  flush_set(state, { bond_edit_mode: `add` })
  click(0)
  click(3)
  flush_set(state, { bond_edit_mode: `delete` })
  click(0.2) // straight down through atom 0's cap before the bond's hit cylinder
  expect(state.added_bonds).toEqual([])
})

// The move gizmo pushes its undo point on the first move, not the press (which cleared redo),
// and a drag ending without mouseUp (pointercancel, unmount) must release dragging_atoms.
test(`move gizmo pushes one undo point per drag and releases on every drag end`, () => {
  const interactivity = spy_interactivity()
  let gizmo_props: Partial<ComponentProps<typeof extras.TransformControls>> = {}
  vi.spyOn(extras, `TransformControls`).mockImplementation(
    (_anchor, props) => ((gizmo_props = props), {}),
  )
  const [on_operation_start, on_sites_moved, on_add_atom] = [vi.fn(), vi.fn(), vi.fn()]
  const state = $state<SceneProps>({
    dragging_atoms: false,
    selected_sites: [0, 1],
    add_atom_mode: false,
  })
  mount_structure(
    {
      structure: { sites: carbons_at(0, 2) },
      show_bonds: `never`,
      measure_mode: `edit-atoms`,
      on_operation_start,
      on_sites_moved,
      on_add_atom,
    },
    state,
  )
  const { object, onmouseDown, onmouseUp, onobjectChange } = gizmo_props
  if (!object || !onmouseDown || !onmouseUp || !onobjectChange)
    throw new Error(`Missing move gizmo`)
  const dom = document.createElement(`div`)
  const controls = new TransformControls(new OrthographicCamera(), dom)
  controls.disconnect() // the test presses and releases: three must not raycast on dom events
  controls.addEventListener(`mouseUp`, () => onmouseUp(gizmo_event))
  const gizmo_event = { target: controls } as Parameters<typeof onmouseDown>[0]
  // three grabs the hovered axis and starts the drag before it sends mouseDown
  const press = () => {
    Object.assign(controls, { dragging: true, axis: `X` })
    onmouseDown(gizmo_event)
  }
  // press and release in place, with a snapped zero move in between
  press()
  onobjectChange(gizmo_event)
  controls.pointerUp(null)
  expect(on_operation_start).not.toHaveBeenCalled()
  expect(on_sites_moved).not.toHaveBeenCalled()
  press()
  // threlte re-attaches the object once it sees the drag, and detaching clears the axis:
  // without it every later move and the release are ignored
  controls.detach()
  controls.attach(object)
  expect(controls.axis).toBe(`X`)
  for (const x_coord of [1.5, 2]) {
    object.position.set(x_coord, 0, 0)
    onobjectChange(gizmo_event)
  }
  controls.pointerUp(null)
  expect([controls.axis, controls.dragging]).toEqual([null, false])
  expect(on_operation_start).toHaveBeenCalledOnce()
  const move = [
    [0, 1],
    [0.5, 0, 0],
  ]
  expect(on_sites_moved.mock.calls).toEqual([move, move])
  // pointercancel drops the pointer capture without a pointerup
  press()
  flushSync()
  expect(state.dragging_atoms).toBe(true)
  dom.dispatchEvent(new PointerEvent(`lostpointercapture`))
  flushSync()
  expect([state.dragging_atoms, controls.dragging]).toEqual([false, false])
  // deselecting mid-drag unmounts the gizmo, which gets no mouseUp; the drag's move pushed
  // its one undo point and the unmount pushes none
  press()
  object.position.set(3, 0, 0)
  onobjectChange(gizmo_event)
  flushSync()
  expect(state.dragging_atoms).toBe(true)
  flush_set(state, { selected_sites: [] })
  expect(state.dragging_atoms).toBe(false)
  expect(on_operation_start).toHaveBeenCalledTimes(2)
  // the click ending a press on a handle is none on the atom behind it, nor on the add-atom
  // plane; one after the next press is
  pointer_at(interactivity(), 0)
  expect(state.selected_sites).toEqual([])
  dom.dispatchEvent(new PointerEvent(`pointerdown`))
  pointer_at(interactivity(), 0)
  expect(state.selected_sites).toEqual([0])
  flush_set(state, { add_atom_mode: true })
  gizmo_props.onmouseDown?.(gizmo_event)
  controls.pointerUp(null)
  pointer_at(interactivity(), 5, 5)
  expect(on_add_atom).not.toHaveBeenCalled()
  dom.dispatchEvent(new PointerEvent(`pointerdown`))
  pointer_at(interactivity(), 5, 5)
  expect(on_add_atom).toHaveBeenCalledOnce()
})

// The add-atom plane sits inside the manual-rotation groups: its hit point is in world space
// and must be mapped back into the structure frame, or a rotated view places atoms elsewhere
test(`add-atom click places the atom in the structure frame of a rotated scene`, () => {
  const interactivity = spy_interactivity()
  const on_add_atom = vi.fn()
  // two carbons along x: the rotation pivot (center of mass) is [1, 0, 0]
  mount_structure({
    structure: { sites: carbons_at(0, 2) },
    show_bonds: `never`,
    measure_mode: `edit-atoms`,
    add_atom_mode: true,
    rotation: [0, 0, Math.PI / 2],
    on_add_atom,
  })
  // world [1, 3] is 3 A along +y of the pivot, i.e. 3 A along +x before the 90 deg z rotation
  pointer_at(interactivity(), 1, 3)
  expect(on_add_atom.mock.calls).toEqual([
    [[4, 0, 0].map((coord) => expect.closeTo(coord, 9)), `C`],
  ])
})

// Reset aims at the content's center as drawn, rotated by `rotation` about the center of mass:
// a heavy I at x = 10 puts the pivot at 8.49, so the bounding-box center x = 5 turned 180 deg
// about y lands at 2 * 8.49 - 5 = 11.98.
test(`reset target follows a manual rotation of an off-pivot molecule`, () => {
  const bound = $state<SceneProps>({
    reset_view: undefined,
    camera_target: undefined,
    rotation: [0, 0, 0],
  })
  const structure = {
    sites: [...carbons_at(0, 1), make_site(`I`, [0, 0, 0], [10, 0, 0], `I`)],
  }
  // a measured viewer: reset re-frames, which a hidden (0x0) one skips
  mount_structure({ structure, show_atoms: false, width: 400, height: 300 }, bound)
  const pivot = get_center_of_mass(structure)?.[0] ?? NaN
  const reset_target = () => {
    bound.reset_view?.()
    return bound.camera_target?.[0]
  }
  expect(reset_target()).toBeCloseTo(5, 9)
  bound.rotation = [0, Math.PI, 0]
  flushSync()
  expect(reset_target()).toBeCloseTo(2 * pivot - 5, 9)
})

test(`a viewer given only a camera_position mounts and resets to its pivot`, () => {
  const bound = $state<SceneProps>({
    reset_view: undefined,
    camera_position: [3, 14, 6],
    camera_target: undefined,
  })
  const structure = { sites: carbons_at(0, 4) }
  mount_structure({ structure, show_atoms: false, width: 400, height: 300 }, bound)
  expect(bound.camera_position).toEqual([3, 14, 6])
  bound.reset_view?.()
  expect(bound.camera_target).toEqual(get_center_of_mass(structure))
})

// The fit zoom measures content along the camera's view of it as drawn: a 20 A rod along x,
// turned 90 deg about z, stands upright on screen, so a 800x200 viewport fits it by its height
test(`fit zoom measures a rotated rod as drawn`, () => {
  const fit_zoom = (rotation: Vec3): number => {
    const bound = $state<SceneProps>({ initial_computed_zoom: undefined })
    mount_structure(
      {
        structure: { sites: carbons_at(0, 20) },
        rotation,
        width: 800,
        height: 200,
        camera_direction: [0, 0, 1],
      },
      bound,
    )
    return bound.initial_computed_zoom ?? NaN
  }
  const [flat, upright] = [fit_zoom([0, 0, 0]), fit_zoom([0, 0, Math.PI / 2])]
  // the rod spans 4x the viewport's height-limited share once upright
  expect(upright).toBeLessThan(flat / 3)
})

// Cl to the Na image at abc [1, 0, 1] of rock salt, stored by base sites and cell shift
const na_cl_image_bond: StructureBond = {
  site_idx_1: 0,
  site_idx_2: 1,
  order: 1,
  cell_shift: [-1, 0, -1],
}
// The bonds binding addresses base sites: a bond picked to an image atom is stored as base
// site plus cell shift, never the image's display index (another atom once images renumber)
test(`edit-bonds stores a bond to an image atom by base site and cell shift`, () => {
  const interactivity = spy_interactivity()
  const state = $state<{ added_bonds: StructureBond[] }>({ added_bonds: [] })
  // 5.2 A apart: too far for a calculated bond, so the pick adds one
  const { scene } = mount_structure(
    {
      structure: get_pbc_image_sites(nacl(), image_options(`none`)),
      show_bonds: `never`,
      measure_mode: `edit-bonds`,
    },
    state,
  )
  pointer_at(interactivity(), 3, 3) // Cl
  pointer_at(interactivity(), 6, 0) // topmost Na copy on this column, the image at abc [1, 0, 1]
  expect(state.added_bonds).toEqual([na_cl_image_bond])
  // ...yet drawn where it was picked: between Cl and that Na image (and every other copy pair
  // on screen), not from the base Na toward an empty spot outside the cell
  const [bond_mesh] = meshes_of(scene, BondMesh)
  const ends = bond_endpoints(bond_mesh).map((pair) =>
    pair
      .map((point) => point.map((coord) => Math.round(coord)))
      .toSorted((point_a, point_b) => point_a[0] - point_b[0]),
  )
  expect(ends).toContainEqual([
    [3, 3, 3],
    [6, 0, 6],
  ])
  expect(ends.flat().every((point) => point.every((coord) => coord >= 0 && coord <= 6))).toBe(
    true,
  )
})

// An added periodic bond is drawn only between on-screen copies: none with images off, and an
// image hidden by its property value takes its bond with it
test.each([
  [`images shown`, true, false, 1],
  [`images off`, false, false, 0],
  [`the image copy hidden`, true, true, 0],
])(
  `an added periodic bond with %s draws only on-screen copies`,
  (_label, images, hide_image, n_drawn) => {
    const structure = images ? get_pbc_image_sites(nacl(), image_options(`none`)) : nacl()
    // the one Na copy bonded to Cl: the image at abc [1, 0, 1]
    const image_idx = structure.sites.findIndex(
      ({ abc, provenance }) => provenance?.image_of === 0 && abc.join(`,`) === `1,0,1`,
    )
    const values = structure.sites.map((_site, idx) => (idx === image_idx ? 1 : 0))
    const { scene } = mount_structure({
      structure,
      show_bonds: `never`,
      added_bonds: [na_cl_image_bond],
      property_colors: { colors: values.map(() => `red`), values },
      hidden_prop_vals: new SvelteSet(hide_image ? [1] : []),
    })
    expect(meshes_of(scene, BondMesh)[0]?.count ?? 0).toBe(n_drawn)
  },
)

// An added bond echoed back on the structure reads as explicit: deleting it must undo the
// addition alone, not also record a removal, so add + delete cancel out
test(`deleting an added bond echoed back as an explicit bond leaves no edits`, () => {
  const interactivity = spy_interactivity()
  const crystal = nacl()
  crystal.properties = { bonds: [na_cl_image_bond] } // as the session emits it
  const state = $state<SceneProps>({
    added_bonds: [na_cl_image_bond],
    removed_bonds: [],
    bond_order_overrides: [],
  })
  mount_structure(
    {
      structure: get_pbc_image_sites(crystal, image_options(`none`)),
      show_bonds: `always`,
      measure_mode: `edit-bonds`,
      bond_edit_mode: `delete`,
    },
    state,
  )
  const scene_interactivity = interactivity()
  // mid-bond between Cl at [3, 3, 3] and the Na image at [6, 0, 6]; reordering it edits the
  // addition too, rather than turning it into an override
  pointer_at(scene_interactivity, 4.5, 1.5, right_click, { button: 2 })
  menu_button(`Double`)?.click()
  flushSync()
  expect(state.added_bonds).toEqual([{ ...na_cl_image_bond, order: 2 }])
  expect(state.bond_order_overrides).toEqual([])
  pointer_at(scene_interactivity, 4.5, 1.5)
  expect([state.added_bonds, state.removed_bonds]).toEqual([[], []])
})

// A site label button selects its atom on a pointer press, and on the bare click (detail 0)
// keyboard and screen-reader activation send; a pointer's own click must not toggle it back
test(`site label buttons select on press and on keyboard or assistive activation`, () => {
  const state = $state<{ selected_sites: number[] }>({ selected_sites: [] })
  mount_structure(
    { structure: { sites: carbons_at(0, 3) }, show_bonds: `never`, show_site_labels: true },
    state,
  )
  const [first, second] = document.querySelectorAll<HTMLButtonElement>(`.atom-label`)
  first.dispatchEvent(new PointerEvent(`pointerdown`, { bubbles: true }))
  first.dispatchEvent(new MouseEvent(`click`, { bubbles: true, detail: 1 }))
  flushSync()
  expect(state.selected_sites).toEqual([0])
  second.click()
  flushSync()
  expect(state.selected_sites).toEqual([0, 1])
})

// Every label promoted to its own compositor layer froze the tab for 13 s on hiding 47k labels:
// past 1000 labels they share the overlay's. Label text follows the label toggles.
test.each([
  { n_atoms: 3, layered: true },
  { n_atoms: 1001, layered: false },
])(`$n_atoms site labels get own layers: $layered`, ({ n_atoms, layered }) => {
  const state = $state({ show_site_indices: false })
  const x_coords = Array.from({ length: n_atoms }, (_unused, idx) => idx * 5)
  mount_structure(
    {
      structure: { sites: carbons_at(...x_coords) },
      show_bonds: `never`,
      show_site_labels: true,
    },
    state,
  )
  const overlay = document.querySelector(`.site-labels-overlay`)
  expect(overlay?.classList.contains(`layered`)).toBe(layered)
  const labels = document.querySelectorAll(`.atom-label`)
  expect([labels.length, labels[1].textContent.trim()]).toEqual([n_atoms, `C`])
  state.show_site_indices = true
  flushSync()
  expect(labels[1].textContent.replaceAll(/\s/g, ``)).toBe(`C-2`)
})

// The order menu of a bond to an image atom reads its order by the canonical key (base sites +
// cell shift, as edits store it), not the rendered key, which matched no edit
test(`bond order menu on an image atom's bond shows that bond's edited order`, () => {
  const interactivity = spy_interactivity()
  // O on the x = 0 face gets an image at x = 10, 1.6 A from Si: the perceived bond ends there
  const crystal = make_crystal(10, [
    [`Si`, [0.84, 0.5, 0.5]],
    [`O`, [0, 0.5, 0.5]],
  ])
  mount_structure({
    structure: get_pbc_image_sites(crystal, image_options(`none`)),
    show_bonds: `always`,
    measure_mode: `edit-bonds`,
    bond_order_overrides: [{ site_idx_1: 0, site_idx_2: 1, order: 3, cell_shift: [1, 0, 0] }],
  })
  // mid-bond between Si at x = 8.4 and the O image at x = 10
  pointer_at(interactivity(), 9.2, 5, right_click, { button: 2 })
  expect(doc_query(`.bond-context-menu strong`).textContent).toBe(`Bond Order (3)`)
})

// A delete-mode bond is hit anywhere in its 5x wide cylinder, also under a cutaway (raycasting
// its strands to skip clipped parts); a bond the cutaway removes entirely stays unpickable.
const surface_slab = (axis: 0 | 1, position: number, thickness: number): StructureCutaway => ({
  mode: `slab`,
  axis,
  position,
  thickness,
  whole_atoms: false,
  cartesian_to_fractional: new Matrix4(),
})
// oxfmt-ignore
test.each<[string, number, StructureCutaway | undefined, Site[]?, number?]>([
  [`no cutaway`, 0, undefined],
  [`a cutaway keeping its middle`, 0, surface_slab(0, 1.5, 1)],
  [`a cutaway clipping it entirely`, 1, surface_slab(1, 0.3, 0.1)],
  // A whole-atom cutaway draws a center's whole shell, so its bonds past the slab stay
  // editable (their hit cylinders were clipped): Cl in the slab is the center, the click lands
  // on its bond to the Na 2 A above at z ~ 1, outside the slab.
  [`a whole-atom slab past its shell bond`, 0, whole_atom_cutaway(),
    [make_site(`Na`, [0, 0, 0], [3, 0, 2], `Na`), make_site(`Cl`, [0, 0, 0], [0, 0, 0.05], `Cl`)], 0],
])(
  `delete-mode click by a bond with %s leaves %i bonds`,
  (_label, n_bonds, cutaway, sites = carbons_at(0, 3), y_coord = 0.3) => {
    const interactivity = spy_interactivity()
    const state = $state<{ added_bonds: StructureBond[] }>({
      added_bonds: [{ site_idx_1: 0, site_idx_2: 1, order: 1 }],
    })
    mount_structure(
      {
        structure: { sites },
        show_bonds: `never`,
        bond_thickness: 0.1,
        measure_mode: `edit-bonds`,
        bond_edit_mode: `delete`,
        cutaway,
      },
      state,
    )
    // 0.3 Å beside the bond axis: outside its 0.1 Å radius, inside the 0.5 Å hit radius
    pointer_at(interactivity(), 1.5, y_coord)
    expect(state.added_bonds).toHaveLength(n_bonds)
  },
)

// A keyed hit cylinder outlives thickness changes and bond moves, so its transform must follow
// both: it kept its first radius and stayed pickable only where first drawn
test(`delete-mode hit cylinders follow bond thickness and bond moves`, () => {
  const interactivity = spy_interactivity()
  const state = $state<SceneProps>({
    added_bonds: [{ site_idx_1: 0, site_idx_2: 1, order: 1 }],
    bond_thickness: 0.02,
    structure: { sites: carbons_at(0, 3) },
  })
  mount_structure(
    { show_bonds: `never`, measure_mode: `edit-bonds`, bond_edit_mode: `delete` },
    state,
  )
  const click_at = (x_coord: number) => pointer_at(interactivity(), x_coord, 0.3)
  click_at(1.5)
  expect(state.added_bonds).toHaveLength(1) // 0.3 Å is outside the 0.1 Å hit radius
  // same sites and bond key, new place
  flush_set(state, { structure: { sites: carbons_at(10, 13) }, bond_thickness: 0.1 })
  click_at(1.5)
  expect(state.added_bonds).toHaveLength(1) // nothing is drawn there anymore
  click_at(11.5)
  expect(state.added_bonds).toEqual([])
})

// Edit-bonds hit targets are one raycast target for all bonds and one for all atoms: a Threlte
// mesh each took 9 s to enter the mode on a 5k-atom cell (each registration scans all others)
test(`edit-bonds registers as many hit targets for 30 atoms as for 3`, () => {
  const capture = vi.spyOn(extras, `interactivity`)
  const targets = (n_atoms: number, bond_edit_mode: `add` | `delete`) => {
    mount_structure({
      structure: {
        sites: carbons_at(...Array.from({ length: n_atoms }, (_, idx) => idx * 1.4)),
      },
      show_bonds: `always`,
      measure_mode: `edit-bonds`,
      bond_edit_mode,
    })
    const result = capture.mock.results.at(-1)
    if (result?.type !== `return`) throw new Error(`Missing scene interactivity`)
    return result.value.interactiveObjects.length
  }
  for (const mode of [`add`, `delete`] as const)
    expect(targets(30, mode)).toBe(targets(3, mode))
})

// The hover highlight is a keyed cylinder too: it must follow the bond thickness (a new
// structure, the other way its bond could move, clears the hover)
test(`edit-bonds hover highlight follows bond thickness`, () => {
  const interactivity = spy_interactivity()
  let bond_thickness = $state(0.1)
  const { scene } = mount_structure({
    structure: { sites: carbons_at(0, 3) },
    get bond_thickness() {
      return bond_thickness
    },
    show_bonds: `never`,
    measure_mode: `edit-bonds`,
    bond_edit_mode: `delete`,
    added_bonds: [{ site_idx_1: 0, site_idx_2: 1, order: 1 }],
  })
  scene.updateMatrixWorld()
  pointer_at(interactivity(), 1.5, 0, [`pointermove`])
  // the translucent highlight: the one raycast-disabled cylinder with an opacity-0.25 material
  const highlight = () => {
    const found: Mesh[] = []
    scene.traverse((object) => {
      if (object instanceof Mesh && object.material.opacity === 0.25) found.push(object)
    })
    if (found.length !== 1)
      throw new Error(`expected one hover highlight, got ${found.length}`)
    return found[0]
  }
  const radius = () => new Vector3().setFromMatrixColumn(highlight().matrix, 0).length()
  const center_x = () => new Vector3().setFromMatrixPosition(highlight().matrix).x
  expect([radius(), center_x()]).toEqual([expect.closeTo(0.11, 6), expect.closeTo(1.5, 6)])
  bond_thickness = 0.2
  flushSync()
  expect([radius(), center_x()]).toEqual([expect.closeTo(0.22, 6), expect.closeTo(1.5, 6)])
  // the highlight's material is disposed with it when the pointer leaves the bond
  const dispose_spy = vi.spyOn(MeshBasicMaterial.prototype, `dispose`)
  const material = highlight().material
  pointer_at(interactivity(), 1.5, 0, [`pointerleave`])
  expect(dispose_spy.mock.contexts).toContain(material)
})

// Open cylinders halve the bond triangles; bonds close their ends only where one could show:
// hidden, translucent or tiny atoms, and centers hidden by polyhedra_hide_center_atoms (also
// in a whole-atom cutaway, which otherwise renders complete atoms).
test.each<[string, number, SceneProps]>([
  [`default atoms`, 96, {}],
  [`hidden atoms`, 192, { show_atoms: false }],
  [`translucent atoms`, 192, { atom_opacity: 0.5 }],
  [`atoms thinner than the bonds`, 192, { atom_radius: 0.1 }],
  ...[false, true].flatMap((hide_centers) =>
    [false, true].map((slab): [string, number, SceneProps] => [
      `SiO4 centers hidden=${hide_centers} in whole-atom slab=${slab}`,
      hide_centers ? 192 : 96,
      {
        structure: sio4(),
        show_polyhedra: `always`,
        polyhedra_hide_center_atoms: hide_centers,
        bond_thickness: 0.05,
        cutaway: slab ? whole_atom_cutaway() : undefined,
      },
    ]),
  ),
])(`Scene bonds with %s draw %i triangles per cylinder`, (_label, triangles, props) => {
  const { scene } = mount_structure({
    structure: { sites: carbons_at(0, 1.4) },
    show_bonds: `always`,
    show_polyhedra: `never`,
    ...props,
  })
  const [mesh] = meshes_of(scene, BondMesh)
  expect(mesh?.count).toBe(props.structure ? 4 : 1)
  expect(mesh?.geometry.index?.count).toBe(triangles * 3)
})

// Two C 1.4 Å apart through the x face of a 10 Å cell, bonded only via site 1's image
const periodic_pair = () => {
  const structure = carbon_crystal(10, [0.07, 0.5, 0.5], [0.93, 0.5, 0.5])
  const bond: BondPair = {
    site_idx_1: 0,
    site_idx_2: 1,
    pos_1: [0.7, 5, 5],
    pos_2: [-0.7, 5, 5],
    bond_length: 1.4,
    cell_shift: [-1, 0, 0],
  }
  cache_prepared_bonds(structure, `electroneg_ratio`, {}, [bond])
  return structure
}

// A distance line as thick as the bond hid double and triple bonds: a measured drawn bond is
// tinted strand by strand instead. Unbonded pairs, undrawn bonds and bonds that only reach the
// other atom's image get a single thin line.
// oxfmt-ignore
test.each<[string, number[], BondOrder, SceneProps, number]>([
  [`single bond`, [0, 1], 1, {}, 1],
  [`double bond`, [0, 1], 2, {}, 2],
  [`triple bond`, [0, 1], 3, {}, 3],
  [`unbonded pair`, [0, 2], 1, {}, 0],
  [`hidden bond`, [0, 1], 2, { show_bonds: `never`, show_polyhedra: `always` }, 0],
  [`pair bonded via an image`, [0, 1], 1, { structure: periodic_pair(), show_cell_vectors: false }, 0],
])(
  `distance measurement of a %s tints %i bond strands (0: one line)`,
  (_label, measured_sites, order, props, strands) => {
    const { scene } = mount_structure({
      structure: {
        sites: carbons_at(0, 1.3, 6),
        properties: { bonds: [{ site_idx_1: 0, site_idx_2: 1, order }] },
      },
      show_bonds: `always`,
      show_polyhedra: `never`,
      measure_mode: `distance`,
      measured_sites,
      ...props,
    })
    scene.updateMatrixWorld()
    const measure_lines = measure_cylinders(scene)
    const bonded = strands > 0
    expect(measure_lines).toHaveLength(bonded ? strands : 1)
    // strands sit side by side across the bond axis (x), not stacked on one line
    const strand_offsets = new Set(measure_lines.map(({ position }) => position.z.toFixed(3)))
    expect(strand_offsets.size).toBe(measure_lines.length)
    // a bond's tint pulses with the selected atoms (twice their 10-20% opacity), a line is solid
    for (const material of measure_lines.flatMap((mesh) => [mesh.material].flat())) {
      expect(material.transparent).toBe(bonded)
      expect(material.opacity).toBeGreaterThanOrEqual(bonded ? 0.2 : 1)
      expect(material.opacity).toBeLessThanOrEqual(bonded ? 0.4 : 1)
    }
    // an unbonded pair's line is thinner than any bond
    if (!bonded) expect(measure_lines[0]?.scale.x).toBe(0.035)
    expect(document.querySelector(`.measure-label`)?.textContent?.trim()).toMatch(/\d.*Å$/)
  },
)

// Hiding an element drops its bonds, reading the visibility props once per change rather than
// per bond endpoint (each read crosses three components: 140 ms on a 48k-atom supercell)
test(`hidden elements drop their bonds, read once per change`, () => {
  const sites = carbons_at(...Array.from({ length: 30 }, (_unused, idx) => idx * 1.4))
  sites[15] = make_site(`N`, [0, 0, 0], sites[15].xyz, `N`)
  let hidden = $state.raw(new Set<ElementSymbol>())
  let hidden_reads = 0
  const { scene } = mount_structure({
    structure: { sites },
    show_bonds: `always`,
    show_polyhedra: `never`,
    get hidden_elements() {
      hidden_reads += 1
      return hidden
    },
  })
  const bond_count = () =>
    meshes_of(scene, BondMesh).reduce((sum, mesh) => sum + mesh.count, 0)
  expect(bond_count()).toBe(29)
  hidden_reads = 0
  hidden = new Set([`N`])
  flushSync()
  expect(bond_count()).toBe(27)
  expect(hidden_reads).toBeLessThan(10) // 118 when read per bond endpoint
})

// Finding the measured pairs' bonds reads the bonds prop once for all pairs: its getter
// crosses three components, and per-bond reads took 35 ms on a 48k-atom supercell's 110k bonds
test(`measured pairs' bond lookup reads the bonds prop once`, () => {
  const sites = carbons_at(...Array.from({ length: 41 }, (_unused, idx) => idx * 1.3))
  const bond = (idx_1: number, idx_2: number): BondPair => ({
    site_idx_1: idx_1,
    site_idx_2: idx_2,
    pos_1: sites[idx_1].xyz,
    pos_2: sites[idx_2].xyz,
    bond_length: 1.3,
  })
  // the chain's other bonds first, the measured pair's last
  const bonds = [...[...sites.keys()].slice(2).map((idx) => bond(idx - 1, idx)), bond(0, 1)]
  let bond_reads = 0
  const { scene, unmount_scene } = mount_scene((anchor) =>
    MeasurementOverlays(anchor, {
      sites,
      measured_sites: [0, 1, 2],
      measure_mode: `distance`,
      lattice: null,
      label_offset: [0, 0.5, 0],
      line_color: `gray`,
      get bonds() {
        bond_reads += 1
        return bonds
      },
      bond_thickness: 0.1,
      pulse_opacity: 0.1,
      site_radius: () => 0.5,
    }),
  )
  onTestFinished(unmount_scene)
  flushSync()
  expect([measure_cylinders(scene)[0]?.material, bond_reads]).toEqual([
    expect.objectContaining({ transparent: true }), // a tinted bond strand, not a line
    1,
  ])
})

// Angle mode labels and arcs every angle of the picked triangle, not just the second pick's; a
// triangle across a cell face is unwrapped once, so its edges and arcs meet at its corners.
// oxfmt-ignore
test.each<[string, SceneProps, number[], number]>([
  // angles at the right-angle corner, site 0, then the others (one decimal); edges: the double
  // bond's two tinted strands plus two thin lines to the third pick
  [`molecule`, { structure: {
    sites: [...carbons_at(0, 1.3), make_site(`C`, [0, 0, 0], [0, 2, 0], `C`)],
    properties: { bonds: [{ site_idx_1: 0, site_idx_2: 1, order: 2 }] },
  } }, [90, 57, 33], 4],
  [`triangle across a cell face`, {
    structure: carbon_crystal(10, [0.1, 0.5, 0.5], [0.9, 0.5, 0.5], [0.95, 0.7, 0.5]),
    show_bonds: `never`,
    show_cell_vectors: false,
  }, [53.1, 76, 50.9], 3],
  // the two 0° end corners of a collinear triangle get no label, and the 180° one no arc
  [`collinear triangle`, { structure: { sites: carbons_at(0, 1.3, 2.6) }, show_bonds: `never` }, [180], 3],
])(
  `angle measurement of a %s labels its angles, arcing every bent one`,
  (_label, props, expected, n_edges) => {
    const { scene } = mount_structure({
      show_bonds: `always`,
      show_polyhedra: `never`,
      measure_mode: `angle`,
      measured_sites: [0, 1, 2],
      ...props,
    })
    const angles = [...document.querySelectorAll(`.measure-label`)].map((label) =>
      Number(label.textContent?.replace(`°`, ``)),
    )
    expect(angles).toEqual(expected)
    const meshes = scene.getObjectsByProperty(`type`, `Mesh`).filter((obj) => obj instanceof Mesh)
    const arcs = meshes.filter(({ geometry }) => geometry instanceof TubeGeometry)
    expect(arcs).toHaveLength(expected.filter((angle) => angle !== 180).length)
    for (const arc of arcs) expect(arc.geometry).toMatchObject({ parameters: { radialSegments: 24 } })
    const edges = measure_cylinders(scene)
    expect(edges).toHaveLength(n_edges)
    for (const edge of edges) expect(edge.geometry).toMatchObject({ parameters: { radialSegments: 48 } })
    // one closed triangle: no edge drawn at a corner's in-cell copy on the far side of the box
    const edge_xs = edges.map(({ position }) => position.x)
    expect(Math.max(...edge_xs) - Math.min(...edge_xs)).toBeLessThan(3)
  },
)

// A torsion straddling a cell face draws its three bonds as short nearest-image hops, labelled
// with the torsion measured from those same hops
test(`dihedral measurement across a cell face`, () => {
  const structure = carbon_crystal(
    10,
    [0.95, 0.6, 0.5],
    [0.95, 0.5, 0.5],
    [0.05, 0.5, 0.5],
    [0.05, 0.5, 0.6],
  )
  const { scene } = mount_structure({
    structure,
    show_bonds: `never`,
    show_cell_vectors: false,
    measure_mode: `dihedral`,
    measured_sites: [0, 1, 2, 3],
  })
  const edges = measure_cylinders(scene)
  expect(edges.map(({ scale }) => scale.y)).toEqual(
    [1, 1, 1].map((len) => expect.closeTo(len, 9)),
  )
  // signed like the raw picks measure under PBC (here a clockwise quarter turn)
  const [pos_1, pos_2, pos_3, pos_4] = structure.sites.map(({ xyz }) => xyz)
  const torsion = dihedral_angle(pos_1, pos_2, pos_3, pos_4, structure.lattice.matrix)
  expect(Math.abs(torsion)).toBeCloseTo(90, 9)
  expect(document.querySelector(`.measure-label`)?.textContent?.trim()).toBe(
    `${format_num(torsion, `.1~f`)}°`,
  )
})

// A site and its own image are a lattice vector apart, not 0 Å (the minimum image of a lattice
// translation); a pair across a cell face reports its nearest image beside the drawn distance
// oxfmt-ignore
test.each([
  [`a site and its own image`, carbon_crystal(3, [0, 0, 0], [1, 0, 0]), /^3 Å$/],
  [`a pair across a cell face`, carbon_crystal(10, [0.05, 0.5, 0.5], [0.95, 0.5, 0.5]), /^PBC: 1 Å\s*Direct: 9 Å$/],
])(`distance label of %s`, (_label, structure, expected) => {
  const props = { show_bonds: `never`, measure_mode: `distance` } as const
  mount_structure({ structure, ...props, measured_sites: [0, 1] })
  expect(document.querySelector(`.measure-label`)?.textContent?.trim()).toMatch(expected)
})

// Depth-tested arcs inside a big vertex atom would be hidden: each clears its own atom's surface
test(`angle arcs clear their vertex atoms`, () => {
  // drawn radius (half the atomic radius x atom_radius) plus 0.2 Å, past 31% of the 1.6 Å edge
  // oxfmt-ignore
  const corners: [ElementSymbol, Vec3, number][] = [
    [`Si`, [1.6, 0, 0], 1.1], [`O`, [0, 0, 0], 0.6], [`Si`, [0, 1.6, 0], 1.1],
  ]
  const { scene } = mount_structure({
    structure: { sites: corners.map(([elem, xyz]) => make_site(elem, [0, 0, 0], xyz, elem)) },
    show_bonds: `never`,
    atom_radius: 2,
    measure_mode: `angle`,
    measured_sites: [0, 1, 2],
  })
  const arc_starts = scene
    .getObjectsByProperty(`type`, `Mesh`)
    .filter((obj) => obj instanceof Mesh)
    .flatMap(({ geometry }) =>
      geometry instanceof TubeGeometry ? [geometry.parameters.path.getPoint(0)] : [],
    )
  expect(
    arc_starts.map((start, idx) => start.distanceTo(new Vector3(...corners[idx][1]))),
  ).toEqual(corners.map(([, , atomic_radius]) => expect.closeTo(atomic_radius + 0.2, 6)))
})

// Mixed-valence sites (pymatgen Fe2+/Fe3+) list one element twice at partial occupancy: drawn as
// one full atom like plain Fe (no seamed half wedges)
test(`Scene draws a mixed-valence site as one full atom`, () => {
  const { scene } = mount_structure({
    structure: { sites: [fe_mixed_site] },
    show_bonds: `never`,
  })
  const wedge_groups: PartialAtoms[] = []
  scene.traverse((object) => {
    if (object instanceof PartialAtoms) wedge_groups.push(object)
  })
  expect([sphere_count(scene), wedge_groups]).toEqual([1, []])
})

// A completion copy draws only while it ends a drawn bond or corners a drawn polyhedron: body-
// centered SrTiO3's 6 Ti copies hide with the bonds (its Ti octahedron sits inside the cell)
test.each([
  [`always`, `crystals`, 21],
  [`never`, `crystals`, 15],
  [`never`, `never`, 15],
] as const)(
  `Scene with bonds %s, polyhedra %s draws %i atoms`,
  (show_bonds, show_polyhedra, n_atoms) => {
    const structure = get_pbc_image_sites(make_srtio3(`body`), image_options(`boundary`))
    expect(structure.sites.filter((site) => site.provenance?.completion)).toHaveLength(6)
    const { scene } = mount_structure({ structure, show_bonds, show_polyhedra })
    expect(sphere_count(scene)).toBe(n_atoms)
  },
)

test(`Scene resolves bond colors per mode and reuses them for matching inputs`, () => {
  // Vitest's TS loader sees the legacy *.svelte declaration; this is a Svelte 5 component.
  const component_module = bond_component as unknown as {
    default: Component<ComponentProps<typeof Bond>>
  }
  const original_bond = component_module.default
  const received_colors: string[][] = []
  let color_mode: BondColorMode | undefined
  vi.spyOn(component_module, `default`).mockImplementation((anchor, props) => {
    $effect(() => {
      received_colors.push(props.site_colors)
    })
    $effect(() => void (color_mode = props.color_mode))
    return original_bond(anchor, props)
  })
  const oxygen_color = colors.element.O
  onTestFinished(() => void (colors.element.O = oxygen_color))
  const view = new FrameView()
  // one bond between sites 0 and 1, 1 Å apart along x
  const one_bond = () =>
    pack_bonds([
      { pos_1: [0, 0, 0], pos_2: [1, 0, 0], site_idx_1: 0, site_idx_2: 1, bond_length: 1 },
    ])
  const make_structure = (revision = 0) => {
    const frame = md_frame([0, 0, 0, 1, 0, 0], [6, 8])
    frame.topology = { kind: `fixed-order`, revision }
    const next = view.update(frame).structure
    const columns = one_bond()
    const placements = prepare_bond_placements(new BondFrame(next, columns))
    cache_prepared_bonds(
      next,
      `electroneg_ratio`,
      {},
      new BondFrame(next, columns, placements),
    )
    return next
  }
  let structure = $state.raw(make_structure())
  const state = $state<{
    bond_color: string
    bond_color_mode: BondColorMode
    property_colors: AtomPropertyColors | null
  }>({ bond_color: `gray`, bond_color_mode: `gradient`, property_colors: null })
  mount_structure(
    {
      get structure() {
        return structure
      },
      show_atoms: false,
      show_bonds: `always`,
      show_polyhedra: `never`,
      bonding_options: {},
      interactive: false,
    },
    state,
  )
  expect(received_colors).toHaveLength(1)
  structure = make_structure()
  flushSync()
  expect(received_colors).toHaveLength(1)
  colors.element.O = `#123456`
  flushSync()
  expect(received_colors).toHaveLength(2)
  expect(received_colors[1][1]).toBe(`#123456`)
  flush_set(state, { bond_color: `white` })
  expect(received_colors).toHaveLength(3)
  structure = make_structure(1)
  flushSync()
  expect(received_colors).toHaveLength(4)
  expect(received_colors[3]).not.toBe(received_colors[2])
  // Editable sites match by species array: a coordinate-only write (a drag move) keeps the
  // colors, a changed species resolves them anew
  const editable = (sites: Site[]) => {
    const next = { sites }
    cache_prepared_bonds(next, `electroneg_ratio`, {}, new BondFrame(next, one_bond()))
    return next
  }
  const sites = [
    make_site(`C`, [0, 0, 0], [0, 0, 0], `C`),
    make_site(`O`, [0, 0, 0], [1, 0, 0], `O`),
  ]
  structure = editable(sites)
  flushSync()
  expect(received_colors).toHaveLength(5)
  structure = editable([{ ...sites[0], xyz: [0.1, 0, 0] }, sites[1]])
  flushSync()
  expect(received_colors).toHaveLength(5)
  structure = editable([sites[0], make_site(`N`, [0, 0, 0], [1, 0, 0], `N`)])
  flushSync()
  expect(received_colors).toHaveLength(6)
  expect(received_colors[5][1]).toBe(colors.element.N)
  // a single custom color replaces every site's and follows bond_color, as it does in the
  // modes coloring a bond by its length or order; split keeps the sites'
  flush_set(state, { bond_color_mode: `custom` })
  expect(received_colors.at(-1)).toEqual([`white`, `white`])
  flush_set(state, { bond_color: `teal` })
  expect(received_colors.at(-1)).toEqual([`teal`, `teal`])
  for (const mode of [`length`, `order`, `split`] as const) {
    const n_resolved = received_colors.length
    flush_set(state, { bond_color_mode: mode })
    expect(color_mode).toBe(mode)
    // modes sharing bond_color reuse the resolved colors
    if (mode === `split`)
      expect(received_colors.at(-1)).toEqual([colors.element.C, colors.element.N])
    else expect(received_colors).toHaveLength(n_resolved)
  }
  // bond ends take the property color their atom shows (an atom without one keeps its
  // element's), which a custom color still replaces
  const n_resolved = received_colors.length
  flush_set(state, { property_colors: { colors: [`red`, ``], values: [1, 2] } })
  expect(received_colors.at(-1)).toEqual([`red`, colors.element.N])
  structure = editable([{ ...sites[0], xyz: [0.2, 0, 0] }, structure.sites[1]])
  flushSync()
  expect(received_colors).toHaveLength(n_resolved + 1)
  // property colors are compared by entry: one edited in place recolors its bond end, an
  // equal new array keeps the resolved colors
  state.property_colors?.colors.splice(0, 1, `blue`)
  flushSync()
  expect(received_colors.at(-1)).toEqual([`blue`, colors.element.N])
  flush_set(state, { property_colors: { colors: [`blue`, ``], values: [1, 2] } })
  expect(received_colors).toHaveLength(n_resolved + 2)
  flush_set(state, { bond_color_mode: `custom` })
  expect(received_colors.at(-1)).toEqual([`teal`, `teal`])
  // a species reassigned in place on a reactive structure recolors its bond end
  const reactive = $state({ sites: [sites[0], make_site(`N`, [0, 0, 0], [1, 0, 0], `N`)] })
  cache_prepared_bonds(reactive, `electroneg_ratio`, {}, new BondFrame(reactive, one_bond()))
  structure = reactive
  flush_set(state, { bond_color_mode: `gradient`, property_colors: null })
  expect(received_colors.at(-1)).toEqual([colors.element.C, colors.element.N])
  reactive.sites[1].species = [{ element: `S`, occu: 1, oxidation_state: 0 }]
  flushSync()
  expect(received_colors.at(-1)).toEqual([colors.element.C, colors.element.S])
})

test(`prepared bonds reuse placements and uniform colors across topology and appearance changes`, () => {
  const structure = {
    sites: Array.from({ length: 6 }, (_unused, idx) =>
      make_site(`C`, [0, 0, 0], [idx, 0, 0], `C`),
    ),
  }
  const make_frame = (count: number, separate_endpoints = false) => {
    const columns = pack_bonds(
      Array.from({ length: count }, (_unused, idx): BondPair => ({
        pos_1: [0, 0, 0],
        pos_2: [1, 0, 0],
        site_idx_1: separate_endpoints ? idx * 2 : 0,
        site_idx_2: separate_endpoints ? idx * 2 + 1 : 1,
        bond_length: 1,
      })),
    )
    const placements = prepare_bond_placements(new BondFrame(structure, columns))
    return new BondFrame(structure, columns, placements)
  }
  let bonds = $state.raw(make_frame(3))
  const state = $state<{
    site_colors: string[]
    thickness: number
    bond_colors?: (string | undefined)[]
    color_mode: BondColorMode
    color_scale: ColorScale
  }>({
    site_colors: [`red`, `red`],
    thickness: 0.1,
    bond_colors: undefined,
    color_mode: `gradient`,
    color_scale: `interpolateViridis`,
  })
  const props = {
    get bonds() {
      return bonds
    },
    ambient_light: 0.7,
    directional_light: 0.3,
  }
  const { scene, unmount_scene } = mount_scene((anchor) =>
    Bond(anchor, bind_props(props, state)),
  )
  onTestFinished(unmount_scene)
  flushSync()
  const mesh = scene.children.find((child): child is BondMesh => child instanceof BondMesh)
  if (!mesh) throw new Error(`Expected a bond mesh`)
  const update = vi.spyOn(mesh, `update`)
  const colors_start = mesh.geometry.getAttribute(`instanceColorStart`)
  const colors_end = mesh.geometry.getAttribute(`instanceColorEnd`)
  if (!(colors_start instanceof InstancedBufferAttribute))
    throw new TypeError(`Expected an instanced color attribute`)
  for (const count of [1, 2, 3]) {
    bonds = make_frame(count)
    const order = vi.spyOn(bonds, `order`)
    flushSync()
    expect(mesh.count).toBe(count)
    expect(order).not.toHaveBeenCalled()
    expect(mesh.geometry.getAttribute(`instanceColorStart`)).toBe(colors_start)
  }
  const rgb = (color: string) => css_to_linear_rgb(color).map(Math.fround)
  for (const palette of [
    [`red`, `blue`],
    [`green`, `green`],
    [`blue`, `red`],
    [`red`, `red`],
  ]) {
    flush_set(state, { site_colors: palette })
    for (const [buffer, color] of [
      [colors_start, palette[0]],
      [colors_end, palette[1]],
    ] as const)
      expect(Array.from(buffer.array)).toEqual(Array(3).fill(rgb(color)).flat())
  }
  // Simulate GPU uploads: the CPU array alone cannot expose lost pending ranges.
  const uploaded = colors_start.array.slice()
  let uploaded_version = colors_start.version
  colors_start.clearUpdateRanges()
  const upload_colors = () => {
    if (colors_start.version === uploaded_version) return
    if (!colors_start.updateRanges.length) uploaded.set(colors_start.array)
    for (const { start, count } of colors_start.updateRanges)
      uploaded.set(colors_start.array.slice(start, start + count), start)
    uploaded_version = colors_start.version
    colors_start.clearUpdateRanges()
  }
  bonds = make_frame(1)
  flush_set(state, { site_colors: [`lime`, `lime`] })
  upload_colors()
  bonds = make_frame(3)
  flushSync()
  upload_colors()
  expect(uploaded).toEqual(colors_start.array)

  bonds = make_frame(2, true)
  flush_set(state, { site_colors: [`red`, `red`, `red`, `red`] })
  upload_colors()
  flushSync(() => {
    state.site_colors[0] = `lime`
  })
  flushSync(() => {
    state.site_colors[2] = `blue`
  })
  upload_colors()
  expect(uploaded).toEqual(colors_start.array)
  // In-place palette edits recolor even though the bonds and palette array are unchanged
  const recolored = Array.from(colors_start.array.subarray(0, 6))
  expect(recolored).toEqual([`lime`, `blue`].flatMap(rgb))
  // An identical bond topology with an identical palette skips the per-cylinder loop
  bonds = make_frame(2, true)
  const order = vi.spyOn(bonds, `order`)
  flushSync()
  expect(order).not.toHaveBeenCalled()
  const uploads = update.mock.calls.length
  const centers = mesh.centers.array.slice()
  for (const value of [-0.2, 0, 0.2]) {
    flush_set(state, { thickness: value })
    expect(mesh.thickness).toBe(value)
    expect(update).toHaveBeenCalledTimes(uploads)
    expect(mesh.centers.array).toEqual(centers)
  }
  // A per-bond override replaces only its own bond's colors; the rest keep their site colors
  bonds = make_frame(2, true)
  flush_set(state, {
    site_colors: [`red`, `green`, `red`, `green`],
    bond_colors: [`blue`, undefined],
  })
  for (const [buffer, site_color] of [
    [colors_start, `red`],
    [colors_end, `green`],
  ] as const)
    expect(Array.from(buffer.array.slice(0, 6))).toEqual([...rgb(`blue`), ...rgb(site_color)])
  flush_set(state, { bond_colors: undefined })

  // By order: a bond with an order takes its BOND_ORDER_COLORS color at both ends (on each of
  // its strands), one without keeps its site colors, and a per-bond override wins
  // from site 0 to one site per bond, `length` away along x
  const ordered = (orders: (BondOrder | undefined)[], lengths = orders.map(() => 1)) => {
    const columns = pack_bonds(
      orders.map((bond_order, idx): BondPair => ({
        pos_1: [0, 0, 0],
        pos_2: [lengths[idx], 0, 0],
        site_idx_1: 0,
        site_idx_2: idx + 1,
        bond_length: lengths[idx],
        bond_order,
      })),
    )
    const sites = [0, ...lengths].map((pos_x) => make_site(`C`, [0, 0, 0], [pos_x, 0, 0], `C`))
    return new BondFrame({ sites }, columns)
  }
  const colors_of = ({ array }: { array: ArrayLike<number> }) =>
    Array.from(array).slice(0, mesh.count * 3)
  bonds = ordered([2, undefined])
  flush_set(state, { color_mode: `order` })
  for (const [color, bond_colors] of [
    [BOND_ORDER_COLORS[2], undefined],
    [`blue`, [`blue`, undefined]],
  ] as const) {
    flush_set(state, { bond_colors: bond_colors && [...bond_colors] })
    const double_bond = [color, color].flatMap(rgb)
    expect(colors_of(colors_start)).toEqual([...double_bond, ...rgb(`red`)])
    expect(colors_of(colors_end)).toEqual([...double_bond, ...rgb(`red`)])
  }
  flush_set(state, { color_mode: `gradient`, bond_colors: undefined })
  expect(colors_of(colors_start)).toEqual(Array(3).fill(rgb(`red`)).flat())

  // By length: the shader colors every bond from its displacement and a ramp over the bonds'
  // lengths, so their color buffers hold only the marker (a negative color) and overrides
  const drawn_material = mesh.material
  expect(mesh.length_color(0, new Color())).toBeUndefined()
  bonds = ordered([undefined, undefined, undefined], [1, 2, 3])
  flush_set(state, { color_mode: `length`, bond_colors: [undefined, `blue`, undefined] })
  expect(mesh.material).not.toBe(drawn_material)
  expect(colors_of(colors_start)).toEqual([-1, -1, -1, ...rgb(`blue`), -1, -1, -1])
  const ramp_colors = (
    fractions: (number | undefined)[],
    interpolate: (fraction: number) => string = d3_sc.interpolateViridis,
  ) => fractions.map((fraction) => fraction !== undefined && rgb(interpolate(fraction)))
  const length_colors = () =>
    [0, 1, 2].map((idx) => mesh.length_color(idx, new Color())?.toArray() ?? false)
  expect(mesh.length_colors).toMatchObject({ min: 1, scale: 0.5 })
  expect(length_colors()).toEqual(ramp_colors([0, undefined, 1]))
  // a set value range keeps a length's color whatever the other bonds' lengths, and lengths
  // outside it take the ramp's ends
  flush_set(state, {
    bond_colors: undefined,
    color_scale: { scheme: `interpolateViridis`, value_range: [2, 4] },
  })
  expect(length_colors()).toEqual(ramp_colors([0, 0, 0.5]))
  // an in-place edit of the scale config (same object, same range) rewrites the ramp too
  if (typeof state.color_scale === `object`) state.color_scale.scheme = `interpolatePlasma`
  flushSync()
  expect(length_colors()).toEqual(ramp_colors([0, 0, 0.5], d3_sc.interpolatePlasma))
  // neither playback nor a changed topology rewrites a color: new lengths only move the
  // ramp's range, and the marker already covers every instance the buffer holds
  const color_version = colors_start.version
  expect(Array.from(colors_start.array)).toEqual(Array(colors_start.array.length).fill(-1))
  flush_set(state, { color_scale: `interpolateViridis` })
  bonds = ordered([undefined, 2], [4, 1])
  flushSync()
  expect(mesh.count).toBe(3)
  bonds = ordered([undefined, undefined, undefined], [1, 5, 2])
  flushSync()
  expect(colors_start.version).toBe(color_version)
  expect(mesh.length_colors).toMatchObject({ min: 1, scale: 0.25 })
  expect(length_colors()).toEqual(ramp_colors([0, 1, 0.25]))
  // bonds as long as each other (to float32 resolution) have no range to spread over, so all
  // take the scale's middle color
  bonds = ordered([undefined, undefined, undefined], [2, 2 + 1e-9, 2])
  flushSync()
  expect(mesh.length_colors).toMatchObject({ min: expect.closeTo(2, 6), scale: 0 })
  expect(length_colors()).toEqual(ramp_colors([0.5, 0.5, 0.5]))
  flush_set(state, { color_mode: `gradient` })
  expect(mesh.material).toBe(drawn_material)
  expect(mesh.length_colors).toBeUndefined()
  expect(colors_of(colors_start)).toEqual(Array(3).fill(rgb(`red`)).flat())

  // A uniform but incomplete palette must still report the absent endpoint color.
  state.site_colors = [`red`]
  expect(() => flushSync()).toThrow(`Missing bond endpoint color for site indices 0, 1`)
})

test(`property-colored Scene frames refresh reused atoms and restore element colors`, () => {
  const sites = [
    make_site(`C`, [0, 0, 0], [0, 0, 0], `C`),
    make_site(`O`, [0, 0, 0], [2, 0, 0], `O`),
    make_site(`H`, [0, 0, 0], [3, 0, 0], `H`),
  ]
  let structure = $state.raw({ sites })
  let carbon_radius = $state(1)
  let property_colors = $state.raw<AtomPropertyColors | null>(null)
  const update_atoms = vi.spyOn(AtomInstances.prototype, `update_atoms`)
  const on_rendered = vi.fn()
  let overlay_pending = $state(true)
  const fit_bounds = vi.spyOn(camera_fit, `structure_fit_frame`)
  const bound = $state<SceneProps>({ reset_view: undefined, camera_target: undefined })
  const props: SceneProps = {
    get structure() {
      return structure
    },
    get render_token() {
      return overlay_pending ? undefined : structure
    },
    on_rendered,
    get property_colors() {
      return property_colors
    },
    measure_mode: `edit-atoms`,
    atom_opacity: 0.6,
    get element_radius_overrides() {
      // Function bindings supply fresh, value-equal options on coordinate updates.
      void structure
      return { C: carbon_radius }
    },
    show_bonds: `never`,
    show_polyhedra: `never`,
    polyhedra_hide_center_atoms: true,
    interactive: false,
    width: 400,
    height: 300,
  }
  const { scene, render_frame } = mount_structure(props, bound)
  render_frame()
  expect(on_rendered).not.toHaveBeenCalled()
  // The pending overlay failed. Nothing else changed to request a draw.
  overlay_pending = false
  flushSync()
  expect(render_frame()).toBe(true)
  expect(on_rendered).toHaveBeenCalledExactlyOnceWith(untrack(() => structure))
  render_frame()
  expect(on_rendered).toHaveBeenCalledOnce()
  const [atoms] = meshes_of(scene, AtomInstances)
  if (!atoms) throw new Error(`Expected an instanced atom mesh`)
  const element_colors = atoms.colors.array.slice()
  property_colors = { colors: [`red`, `blue`, `green`], values: [0, 1, 2] }
  flushSync()
  const previous_atoms = update_atoms.mock.lastCall?.[0].slice()
  expect(previous_atoms).toHaveLength(sites.length)
  const initial_fits = fit_bounds.mock.calls.length
  for (const frame_idx of [1, 2]) {
    structure = {
      sites: sites.map((site) => ({ ...site, xyz: [site.xyz[0], frame_idx, 0] as Vec3 })),
    }
    // The missing property color must use the element palette, even after a colored frame.
    property_colors = {
      colors: frame_idx === 1 ? [`blue`, `red`] : [`red`, `blue`],
      values: [0, 1, 2],
    }
    flushSync()
    render_frame()
    expect(on_rendered).toHaveBeenLastCalledWith(untrack(() => structure))
    expect(on_rendered).toHaveBeenCalledTimes(frame_idx + 1)
    const current_atoms = update_atoms.mock.lastCall?.[0]
    for (let idx = 0; idx < sites.length; idx++)
      expect(current_atoms?.[idx]).toBe(previous_atoms?.[idx])
    expect(Array.from(atoms.colors.array.slice(0, 6))).toEqual(
      frame_idx === 1 ? [0, 0, 1, 1, 0, 0] : [1, 0, 0, 0, 0, 1],
    )
    expect(atoms.colors.array.slice(6, 9)).toEqual(element_colors.slice(6, 9))
    for (let site_idx = 0; site_idx < sites.length; site_idx++) {
      expect(atoms.positions.array[site_idx * 4 + 1]).toBe(frame_idx)
    }
  }
  expect(fit_bounds).toHaveBeenCalledTimes(initial_fits)
  // Reset re-frames the last frame: its center plus its spans along the view
  bound.reset_view?.()
  expect(bound.camera_target?.[1]).toBe(2)
  expect(fit_bounds).toHaveBeenCalledTimes(initial_fits + 2)
  property_colors = null
  flushSync()
  expect(atoms.colors.array).toEqual(element_colors)
  const original_radius = atoms.positions.array[3]
  carbon_radius = 2
  flushSync()
  expect(atoms.positions.array[3]).toBe(original_radius * 2)
  property_colors = { colors: [`red`], values: [0, 1, 2] }
  flushSync()
  // JavaScript callers can supply a property-color record without its color array.
  property_colors = { values: [0, 1, 2] } as AtomPropertyColors
  flushSync()
  expect(atoms.colors.array).toEqual(element_colors)

  // Source properties with image/completion names must not change rendered atom identity.
  const view = new FrameView()
  property_colors = null
  carbon_radius = 3 // Start a numeric render group with its own topology identity.
  const cases: {
    scalar_columns?: Record<string, Float64Array>
    shown?: number[]
    image?: boolean
    generic?: boolean
    provenance?: Site[`provenance`]
  }[] = [
    {},
    {},
    { scalar_columns: { completion_image: new Float64Array([1, 0, 0]) } },
    { scalar_columns: { completion_image: new Float64Array([1, 0, 0]) } },
    {},
    { scalar_columns: { orig_site_idx: new Float64Array([0, 1, 2]) } },
    {},
    { provenance: { image_of: 0, completion: true }, shown: [1, 2] },
    { provenance: { image_of: 0 }, image: true },
    { generic: true },
    {},
    {},
  ]
  for (const [
    frame_idx,
    { scalar_columns, shown = [0, 1, 2], image = false, generic, provenance },
  ] of cases.entries()) {
    const frame = md_frame(
      [0, frame_idx, 0, 2, frame_idx, 0, 3, frame_idx, 0],
      [6, 8, 1],
      frame_idx,
    )
    frame.scalar_columns = scalar_columns
    const snapshot = frame.coordinates.slice()
    const next = view.update(frame).structure
    // An editable copy drops snapshot identity; the next validated frame adopts it again.
    structure = generic ? { ...next, sites: next.sites } : next
    if (provenance) {
      structure = { ...next, sites: next.sites.map((site) => ({ ...site })) }
      if (provenance.completion) structure.sites[0].provenance = provenance
      else for (const site of structure.sites) site.provenance = provenance
    }
    const columns = numeric_sites.get(next)
    if (!columns) throw new Error(`Expected numeric sites`)
    const materialize = vi.spyOn(columns, `materialize`)
    flushSync()
    if (frame_idx === 1 || frame_idx === cases.length - 1)
      expect(materialize).not.toHaveBeenCalled()
    materialize.mockRestore()
    const rendered = update_atoms.mock.lastCall?.[0]
    expect(rendered).toHaveLength(shown.length)
    expect(rendered).toMatchObject(
      shown.map((site_idx) => ({
        site_idx,
        is_image_atom: image,
        position: [sites[site_idx].xyz[0], frame_idx, 0],
      })),
    )
    expect(frame.coordinates).toEqual(snapshot)
    expect(update_atoms.mock.contexts.at(-1)).toMatchObject({
      material: { opacity: image ? 0.3 : 0.6 },
    })
  }
})

// Isosurfaces rebuild a frame (or a worker round trip) after their settings change, so a PNG
// export awaits the scene's `ready` hook until a frame shows the requested surfaces.
test.each([`render`, `unmount`] as const)(
  `PNG export readiness waits for requested isosurfaces, settling on %s`,
  async (outcome) => {
    vi.useFakeTimers({ toFake: [`requestAnimationFrame`, `cancelAnimationFrame`] })
    onTestFinished(() => void vi.useRealTimers())
    const blob = (...idx: number[]) =>
      Math.exp(-idx.reduce((sum, coord) => sum + (coord - 4) ** 2, 0) / 4)
    const surface = (isovalue: number): IsosurfaceSettings => ({
      ...DEFAULT_ISOSURFACE_SETTINGS,
      layers: [
        {
          volume_id: `0`,
          isovalue,
          color: `#3b82f6`,
          negative_color: `#ef4444`,
          show_negative: false,
          opacity: 1,
          visible: true,
        },
      ],
    })
    const state = $state<SceneProps>({
      volumetric_data: [make_volume(make_grid(8, 8, 8, blob))],
      isosurface_settings: surface(0.3),
      atom_opacity: 1,
    })
    const { canvas, render_frame, unmount_scene } = mount_structure(
      { structure: lone_c, show_bonds: `never`, show_polyhedra: `never` },
      state,
    )
    await vi.advanceTimersByTimeAsync(50)
    const ready = scene_registry.get(canvas)?.ready
    if (!ready) throw new Error(`StructureScene registered no PNG readiness hook`)
    // the opacity change repaints the scene before the new surface exists
    flush_set(state, { isosurface_settings: surface(0.5), atom_opacity: 0.5 })
    const pending = ready()
    const settled = vi.fn()
    void pending.then(settled, settled)
    await vi.advanceTimersByTimeAsync(0) // past ready()'s tick, before the rebuild frame
    expect(render_frame()).toBe(true) // drawn before the rebuild: the previous surface
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).not.toHaveBeenCalled()
    if (outcome === `unmount`) await unmount_scene()
    else {
      await vi.advanceTimersByTimeAsync(50) // the rebuild's animation frame
      render_frame()
    }
    if (outcome === `render`) await expect(pending).resolves.toBeUndefined()
    else await expect(pending).rejects.toThrow(`Structure viewer unmounted before`)
  },
)

test(`numeric polyhedra reuse outlines and resolve colors without decoding atom records`, async () => {
  // oxfmt-ignore
  const vertices: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, -1, -1]]
  const poly: Polyhedron = {
    center_site_idx: 0,
    center_orig_idx: 0,
    center_element: `Mg`,
    volume: 1,
    vertices,
    vertex_site_idxs: [1, 2, 3, 4],
    // oxfmt-ignore
    faces: [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]],
  }
  const frame = md_frame([0, 0, 0, ...vertices.flat()], [12, 8, 1, 8, 1])
  const structure = new FrameView().update(frame).structure
  const bonds = new BondFrame(
    structure,
    pack_bonds([
      { pos_1: [0, 0, 0], pos_2: vertices[0], site_idx_1: 0, site_idx_2: 1, bond_length: 1 },
    ]),
  )
  cache_prepared_bonds(structure, `electroneg_ratio`, {}, bonds)
  cache_prepared_polyhedra(bonds, {}, [poly])
  const columns = numeric_sites.get(structure)
  if (!columns) throw new Error(`Expected numeric sites`)
  const get_site = vi.spyOn(columns, `get`)
  const state = $state<SceneProps>({
    polyhedra_color_mode: `custom`,
    polyhedra_show_edges: false,
    show_polyhedra: `always`,
    defer_expensive_geometry: false,
  })
  const property_colors = { colors: [`red`, `blue`], values: [0, 1, 2, 1, 2] }
  const props: SceneProps = {
    structure,
    property_colors,
    show_atoms: false,
    show_bonds: `never`,
    gizmo: false,
    interactive: false,
    polyhedra_color: `yellow`,
  }
  const { scene, unmount_scene } = mount_scene((anchor) =>
    StructureScene(anchor, bind_props(props, state)),
  )
  const disposal = vi.fn()
  const face_disposal = vi.fn()
  try {
    flushSync() // Initial camera fitting may inspect sites; subsequent colors must not.
    get_site.mockClear()
    expect(scene.getObjectByProperty(`isLineSegments2`, true)).toBeUndefined()
    flush_set(state, { polyhedra_show_edges: true })
    const edges = scene.getObjectByProperty(`isLineSegments2`, true)
    const faces = polyhedra_faces(scene)
    if (!(edges instanceof LineSegments2) || !faces)
      throw new Error(`Expected polyhedra faces and outlines`)
    edges.material.addEventListener(`dispose`, disposal)
    const face_geometry = faces.geometry
    face_geometry.addEventListener(`dispose`, face_disposal)
    for (const value of [`vertex`, `center`, `custom`] as const) {
      flush_set(state, { polyhedra_color_mode: value })
      expect(scene.getObjectById(edges.id)).toBe(edges)
      // vertex sites 1-4 alternate O (odd) / H (even), see the atomic numbers above
      const site_color = (site_idx: number) =>
        property_colors.colors[site_idx] ??
        colors.element?.[site_idx % 2 === 1 ? `O` : `H`] ??
        `#808080`
      const expected = merge_polyhedra_buffers(
        [poly],
        value === `custom` ? { mode: value, color: `yellow` } : { mode: value, site_color },
      )
      // recoloring rewrites the same face geometry in place rather than rebuilding it
      expect(faces.geometry).toBe(face_geometry)
      expect(face_geometry.drawRange.count).toBe(expected.triangle_count * 3)
      expect(face_geometry.getAttribute(`color`).array).toEqual(expected.colors)
      expect(face_geometry.getAttribute(`normal`).array).toEqual(expected.normals)
      expect(get_site).not.toHaveBeenCalled()
    }
    for (const visible of [false, true]) {
      flush_set(state, { polyhedra_show_edges: visible })
      expect(edges.visible).toBe(visible)
      flush_set(state, { show_polyhedra: `never` })
      expect(scene.getObjectById(edges.id)).toBeUndefined()
      flush_set(state, { show_polyhedra: `always` })
      expect(scene.getObjectById(edges.id)).toBe(edges)
      expect(edges.visible).toBe(visible)
      expect(disposal).not.toHaveBeenCalled()
      expect(face_disposal).not.toHaveBeenCalled()
    }
    // Deferred geometry keeps the last hulls while their inputs change
    Object.assign(state, { defer_expensive_geometry: true, show_polyhedra: `never` })
    flushSync()
    expect(scene.getObjectById(edges.id)).toBe(edges)
    flush_set(state, { defer_expensive_geometry: false })
    expect(scene.getObjectById(edges.id)).toBeUndefined()
  } finally {
    await unmount_scene()
  }
  expect(disposal).toHaveBeenCalledOnce()
  expect(face_disposal).toHaveBeenCalledOnce()
})

test.each([`atoms`, `arrows`, `bonds`] as const)(
  `%s releases retired meshes during growth and disposes each resource once`,
  async (kind) => {
    const inputs = $state({ count: 2, offset: 0 })
    const positions = $derived(
      Array.from({ length: inputs.count }, (_unused, idx): Vec3 => [idx, inputs.offset, 0]),
    )
    const { scene, disposable_objects, unmount_scene } = mount_scene((anchor) => {
      if (kind === `atoms`)
        return InstancedAtoms(anchor, {
          get atoms() {
            return positions.map((position) => ({ position, radius: 0.5, color: `red` }))
          },
        })
      if (kind === `arrows`)
        return ArrowInstances(anchor, {
          get arrows() {
            return pack_arrows(
              positions.map((position) => ({
                position,
                vector: [0, 1, 0] satisfies Vec3,
                magnitude: 1,
                scale: 1,
                color: `red`,
              })),
              0.1,
              0.2,
              0.3,
            )
          },
        })
      return Bond(anchor, {
        get bonds() {
          return positions.map((position): BondPair => ({
            pos_1: position,
            pos_2: [position[0], position[1] + 1, 0],
            site_idx_1: 0,
            site_idx_2: 1,
            bond_order: 1,
            bond_length: 1,
          }))
        },
        site_colors: [`red`, `blue`],
        color_mode: `gradient`,
        color_scale: `interpolateViridis`,
        thickness: 0.1,
        ambient_light: 0.7,
        directional_light: 0.3,
      })
    })
    type InstanceMesh = AtomInstances | ArrowMesh | BondMesh
    const capacity = (mesh: InstanceMesh) =>
      mesh instanceof AtomInstances
        ? mesh.positions.count
        : mesh instanceof ArrowMesh
          ? mesh.origins.count
          : mesh.centers.count
    const meshes = new Map<InstanceMesh, ReturnType<typeof vi.spyOn>>()
    const resources = new Map<{ dispose: () => void }, ReturnType<typeof vi.spyOn>>()
    let previous_active: InstanceMesh[] = []
    try {
      for (const count of [2, 3, 4, 5, 6, 2, 0, 2]) {
        inputs.count = count
        inputs.offset += 1
        flushSync()
        const active = scene.children.filter(
          (child): child is InstanceMesh =>
            child instanceof AtomInstances ||
            child instanceof ArrowMesh ||
            child instanceof BondMesh,
        )
        expect(active).toHaveLength(kind === `arrows` ? 2 : 1)
        if (kind === `arrows`) {
          const [shafts, heads] = active
          if (!(shafts instanceof ArrowMesh) || !(heads instanceof ArrowMesh))
            throw new TypeError(`Expected shaft and head meshes`)
          expect(shafts.colors).toBe(heads.colors)
          // Two side + two cap triangles per shaft segment, one side + one cap per cone.
          expect(active.map(({ geometry }) => geometry.index?.count)).toEqual([
            48 * 4 * 3,
            48 * 2 * 3,
          ])
        }
        if (previous_active.length && count <= capacity(previous_active[0])) {
          expect(active).toEqual(previous_active)
        }
        for (const mesh of active) {
          expect(mesh.count).toBe(count)
          const color_attributes =
            kind === `bonds`
              ? [`instanceColorStart`, `instanceColorEnd`]
              : [kind === `atoms` ? `atomColor` : `arrowColor`]
          for (const [buffer_idx, name] of color_attributes.entries()) {
            const buffer = mesh.geometry.getAttribute(name)
            const expected = buffer_idx === 0 ? [1, 0, 0] : [0, 0, 1]
            expect(Array.from(buffer.array.slice(0, count * 3))).toEqual(
              Array.from({ length: count }, () => expected).flat(),
            )
          }
          const buffers = Object.entries(mesh.geometry.attributes).filter(
            (entry): entry is [string, InstancedBufferAttribute] =>
              entry[1] instanceof InstancedBufferAttribute,
          )
          const clone_buffer = vi.spyOn(InstancedBufferAttribute.prototype, `clone`)
          const captured = mesh.clone()
          expect(clone_buffer).toHaveBeenCalledTimes(buffers.length)
          for (const [idx, [name, buffer]] of buffers.entries()) {
            const copied = captured.geometry.getAttribute(name)
            // Reuse the buffers cloned with the geometry instead of copying them again.
            expect(copied).toBe(clone_buffer.mock.results[idx].value)
            expect(copied.array).toEqual(buffer.array)
            expect(copied.array).not.toBe(buffer.array)
            expect(copied).toMatchObject({ usage: buffer.usage })
          }
          clone_buffer.mockRestore()
          captured.geometry.dispose()
          if (count === 4) expect(capacity(mesh)).toBe(5)
          if (count > 0) {
            const center_offset =
              kind === `atoms`
                ? 0
                : kind === `bonds`
                  ? 0.5
                  : // a unit arrow with a 0.3 head: shaft 0..0.7, head 0.7..1 (tip on the end)
                    mesh.geometry.type === `ConeGeometry`
                    ? 0.85
                    : 0.35
            const matrix = new Matrix4()
            mesh.getMatrixAt(0, matrix)
            const expected = Math.fround(inputs.offset + center_offset)
            // Arrow offsets now combine rounded origins, lengths and size uniforms.
            const tolerance =
              mesh instanceof ArrowMesh ? 2 * 2 ** -23 * Math.max(1, Math.abs(expected)) : 0
            expect(Math.abs(matrix.elements[13] - expected)).toBeLessThanOrEqual(tolerance)
          }
          if (!meshes.has(mesh)) meshes.set(mesh, vi.spyOn(mesh, `dispose`))
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          for (const resource of [mesh.geometry, ...materials]) {
            if (!resources.has(resource))
              resources.set(resource, vi.spyOn(resource, `dispose`))
            expect(resources.get(resource)).not.toHaveBeenCalled()
          }
        }
        for (const [mesh, dispose] of meshes) {
          expect(dispose).toHaveBeenCalledTimes(active.includes(mesh) ? 0 : 1)
          // Threlte must not retain already-disposed matrices or dispose them a second time.
          if (!active.includes(mesh)) expect(disposable_objects.has(mesh)).toBe(false)
        }
        previous_active = active
      }
    } finally {
      await unmount_scene()
    }
    for (const dispose of [...meshes.values(), ...resources.values()]) {
      expect(dispose).toHaveBeenCalledTimes(1)
    }
  },
)

// Polyhedra settings are kept by value: an equal element list (a host's new settings object,
// which the viewer re-proxies) keeps the hulls, a changed one recomputes them
test(`equal polyhedra settings keep the hulls`, () => {
  const state = $state<SceneProps>({ polyhedra_excluded_elements: [] })
  const { scene } = mount_structure({ structure: sio4(), show_polyhedra: `always` }, state)
  const hulls = vi.spyOn(polyhedra_module, `compute_polyhedra`)
  const faces = polyhedra_faces(scene)
  expect(faces).toBeDefined()
  flush_set(state, { polyhedra_excluded_elements: [] })
  expect(hulls).not.toHaveBeenCalled()
  expect(polyhedra_faces(scene)).toBe(faces)
  flush_set(state, { polyhedra_excluded_elements: [`Si`] })
  expect([hulls.mock.calls.length, polyhedra_faces(scene)]).toEqual([1, undefined])
})

// the scale mode decides whether the host's series maxima set the arrows' scale
test(`series vector maxima and their scale mode reach the vector layers`, () => {
  const build = vi.spyOn(arrow_instances, `build_vector_layers`)
  mount_structure({
    structure: sio4({ force: [0.5, 0, 0] }),
    vector_max_magnitudes: { force: 2 },
    vector_scale_mode: `frame`,
  })
  expect(build.mock.lastCall?.[1]).toMatchObject({
    vector_max_magnitudes: { force: 2 },
    vector_scale_mode: `frame`,
  })
})

// Whole-atom mode selects sites instead of clipping atoms, bonds and polyhedra, but per-site
// overlays (force arrows) keep the surface clip, and shell endpoints outside keep their labels
test(`whole-atom cutaway unclips shells but keeps overlays clipped and endpoint labels`, () => {
  const { scene } = mount_structure({
    structure: sio4({ force: [0.5, 0, 0] }),
    show_bonds: `always`,
    show_polyhedra: `always`,
    show_site_labels: true,
    cutaway: whole_atom_cutaway(),
  })
  const clipped = (object: Object3D): boolean => {
    for (let node = object.parent; node; node = node.parent) {
      if (node instanceof StructureCutawayGroup) return node.enabled
    }
    throw new Error(`${object.type} has no cutaway group`)
  }
  const [atoms, bonds, arrows] = [
    meshes_of(scene, AtomInstances),
    meshes_of(scene, BondMesh),
    meshes_of(scene, ArrowMesh),
  ]
  const polyhedra = polyhedra_faces(scene)
  expect([atoms.length, bonds.length]).toEqual([1, 1])
  expect(arrows.length).toBeGreaterThan(0) // shafts and heads
  expect(polyhedra).toBeDefined()
  expect([...atoms, ...bonds].map(clipped)).toEqual([false, false])
  if (polyhedra) expect(clipped(polyhedra)).toBe(false)
  expect(arrows.every(clipped)).toBe(true)
  // Si center plus its 4 O shell endpoints, all outside the 0.2 thick slab but Si
  expect(document.querySelectorAll(`.site-label`)).toHaveLength(5)
})

// A periodic bond is stored once, from site_idx_1 to an image of site_idx_2: when only
// site_idx_2 is a selected center, its shell bond must start at the center.
// oxfmt-ignore
test.each([
  { case: `center at site_idx_2 only`, z_1: 3, bonds_z: [[0.05, -1]] },
  { case: `both ends are centers`, z_1: -0.05, bonds_z: [[-0.05, 4.05], [0.05, -4.05]] },
])(`whole-atom shell bonds with a periodic bond: $case`, ({ z_1, bonds_z }) => {
  // Cl image one 4 A cell up from its own position at z = 0.05
  const pos_2: Vec3 = [0, 0, 4.05]
  const structure = {
    sites: [
      make_site(`Na`, [0, 0, 0], [0, 0, z_1], `Na0`),
      make_site(`Cl`, [0, 0, 0], [0, 0, 0.05], `Cl1`),
    ],
  }
  const bond: BondPair = {
    site_idx_1: 0,
    site_idx_2: 1,
    pos_1: [0, 0, z_1],
    pos_2,
    bond_length: pos_2[2] - z_1,
    cell_shift: [0, 0, 1],
  }
  cache_prepared_bonds(structure, `electroneg_ratio`, {}, [bond])
  const { scene } = mount_structure({
    structure,
    show_bonds: `always`,
    show_polyhedra: `never`,
    cutaway: whole_atom_cutaway(),
    // both drawn copies of one periodic bond get a hit cylinder (they once shared its key)
    measure_mode: `edit-bonds`,
  })
  const [bond_mesh] = meshes_of(scene, BondMesh)
  if (!bond_mesh) throw new Error(`no bond mesh rendered`)
  // Each bond's two ends on the z axis, in either order
  const on_axis = (z_coord: number) => [0, 0, z_coord].map((val) => expect.closeTo(val, 6))
  const drawn = bond_endpoints(bond_mesh)
  expect(drawn).toHaveLength(bonds_z.length)
  expect(drawn).toEqual(
    expect.arrayContaining(bonds_z.map((ends) => expect.arrayContaining(ends.map(on_axis)))),
  )
})

// A shell neighbor via a periodic bond is placed at the bond's endpoint and at center +
// (pos_2 - pos_1), an ulp apart (0.8999999999999999), which must not draw a second sphere.
test.each([`center first`, `center second`])(
  `whole-atom shells draw one sphere per neighbor despite ulp-different positions (%s)`,
  (order) => {
    const center: Vec3 = [0.2, 0.2, 0]
    // Literal coordinates: built as center + offset they would round-trip exactly
    // oxfmt-ignore
    const images: Vec3[] = [[0.9, 0.9, 0.7], [0.9, -0.5, -0.7], [-0.5, 0.9, -0.7], [-0.5, -0.5, 0.7]]
    const below = ([x_coord, y_coord, z_coord]: Vec3): Vec3 => [x_coord, y_coord, z_coord - 4]
    // Real O positions one 4 A cell down, far outside the slab: reached only via the bonds
    const structure = {
      sites: [
        make_site(`Ti`, [0, 0, 0], center, `Ti0`),
        ...images.map((image, idx) => make_site(`O`, [0, 0, 0], below(image), `O${idx}`)),
      ],
    }
    const bonds = images.map((image, idx): BondPair => {
      const [site_idx_1, site_idx_2, pos_1, pos_2, shift] =
        order === `center first`
          ? ([0, idx + 1, center, image, 1] as const)
          : ([idx + 1, 0, below(image), below(center), -1] as const)
      return {
        site_idx_1,
        site_idx_2,
        pos_1,
        pos_2,
        bond_length: 1.21,
        cell_shift: [0, 0, shift],
      }
    })
    cache_prepared_bonds(structure, `electroneg_ratio`, {}, bonds)
    const { scene } = mount_structure({
      structure,
      show_bonds: `always`,
      show_polyhedra: `always`,
      cutaway: whole_atom_cutaway(),
    })
    expect(sphere_count(scene)).toBe(5) // Ti plus its 4 O images
  },
)

// Movie configs set visuals.cutaway as plain JSON, without a transform: the scene slices the
// structure's own cell instead of crashing on the missing cartesian_to_fractional
test.each([false, true])(
  `a JSON cutaway (whole_atoms=%s) slices the structure's cell`,
  (whole_atoms) => {
    const { scene } = mount_structure({
      structure: carbon_crystal(4, [0, 0, 0.5], [0, 0, 0.1]),
      show_bonds: `never`,
      show_polyhedra: `never`,
      cutaway: { mode: `slab`, axis: 2, position: 0.5, thickness: 0.2, whole_atoms },
    })
    // Whole-atom mode keeps only the selected z = 0.5 atom; surface mode clips the cell's atoms
    if (whole_atoms) expect(sphere_count(scene)).toBe(1)
    else
      expect(
        meshes_of(scene, AtomInstances).flatMap((mesh) => cutaway_planes(mesh)),
      ).toHaveLength(2)
  },
)

test(`Scene marks a volumetric slice plane with a translucent fan fill and a closed outline`, () => {
  // oxfmt-ignore
  const square: Vec3[] = [[0, 0, 1], [2, 0, 1], [2, 2, 1], [0, 2, 1]]
  const state = $state({ slice_polygon: square })
  const { scene } = mount_carbon(state)
  const plane_meshes = () => ({
    outlines: scene.getObjectsByProperty(`type`, `Line`).filter((obj) => obj instanceof Line),
    fill: scene
      .getObjectsByProperty(`type`, `Mesh`)
      .find((obj): obj is Mesh => obj instanceof Mesh && obj.renderOrder === 1000),
  })
  const { outlines, fill } = plane_meshes()
  // the corners plus the first again, closing the outline by hand
  const closed = [...square, square[0]].flat()
  expect([...outlines[0].geometry.getAttribute(`position`).array]).toEqual(closed)
  expect([...(fill?.geometry.index?.array ?? [])]).toEqual([0, 1, 2, 0, 2, 3])
  expect(fill?.material).toMatchObject({ transparent: true, opacity: 0.4, depthWrite: false })

  // a new polygon rebuilds and releases the old buffers; fewer than 3 corners draw nothing
  const dispose = fill && vi.spyOn(fill.geometry, `dispose`)
  flush_set(state, { slice_polygon: square.slice(0, 3) })
  expect(dispose).toHaveBeenCalledOnce()
  flush_set(state, { slice_polygon: square.slice(0, 2) })
  expect(plane_meshes()).toEqual({ outlines: [], fill: undefined })
})

// The hovered-atom tooltip is on by default, a snippet appends rows below the site info and
// false hides it
const extra_row = createRawSnippet(() => ({ render: () => `<div class="extra-row">x</div>` }))
test.each([
  [`default`, undefined, true, false],
  [`snippet`, extra_row, true, true],
  [`false`, false, false, false],
] as const)(`%s atom tooltip: site info %s, extra row %s`, (_label, tooltip, info, extra) => {
  mount_carbon({ active_sites: [0], hovered_idx: 0, tooltip })
  expect(document.querySelector(`.coordinates`) !== null).toBe(info)
  expect(document.querySelector(`.extra-row`) !== null).toBe(extra)
})

test.each([undefined, ` `, 42])(`rejects a malformed site tensor key %j`, (key) => {
  // @ts-expect-error Malformed settings from a JavaScript caller
  const site_tensor: SiteTensorSettings = { key, scale: 1 }
  expect(() => mount_carbon({ site_tensor })).toThrow(/non-empty site tensor key/)
})

test(`rejects duplicate tensor keys before rendering overlays or tooltips`, () => {
  const site_tensor = { key: `efg`, overlays: [{ key: `efg` }] }
  expect(() => mount_carbon({ site_tensor })).toThrow(/Duplicate site tensor key: efg/)
})

function shell_diameters(mesh: InstancedMesh) {
  const matrix = new Matrix4()
  return Array.from({ length: mesh.count }, (_, idx) => {
    mesh.getMatrixAt(idx, matrix)
    return 2 * matrix.getMaxScaleOnAxis()
  })
}

test(`overlays share a single atom but have independent dimensions, labels and visibility`, () => {
  const [site] = carbons_at(0)
  // oxfmt-ignore
  site.properties = {
    shielding: [[1, 0, 0], [0, 6, 0], [0, 0, 8]],
    efg: [[2, 0, 0], [0, -3, 0], [0, 0, 1]],
  }
  const state = $state<SceneProps>({
    atom_radius: DEFAULTS.structure.atom_radius,
    series_key: `run`,
    structure: { sites: [site], properties: { tensor_units: { shielding: `ppm` } } },
    site_tensor: {
      key: `shielding`,
      label: `span`,
      show_shell: false,
      overlays: [{ key: `efg`, color: `#ff0000`, scale: 1, show_axes: true }],
    },
    hovered_idx: 0,
    active_sites: [0],
    active_highlight_color: `#2563eb`,
  })
  const { scene, dom } = mount_structure({ show_bonds: `never` }, state)
  const [rings, overlay] = meshes_of(scene, InstancedMesh)
  expect(sphere_count(scene)).toBe(1)
  expect([rings.count, overlay.count]).toEqual([1, 1])
  expect(rings.material).toMatchObject({ visible: true })
  expect(overlay.getColorAt(0, new Color()).toArray()).toEqual([1, 0, 0])
  const text = doc_query(`[role="tooltip"]`).textContent.replaceAll(/\s+/g, ` `)
  expect(text).toContain(`shielding (ppm) · Haeberlen`)
  expect(text).toContain(`efg · NQR`)
  expect(text).toContain(`Skew: −0.4286`)
  expect(text).toContain(`Vzz: −3 · ηQ: 0.3333`)
  expect(
    Array.from(document.querySelectorAll(`.principal-values .color-key`), (chip) =>
      chip.textContent.replaceAll(/\s+/g, ` `).trim(),
    ),
  ).toEqual([`X 8`, `Y 6`, `Z 1`, `X 1`, `Y 2`, `Z −3`])
  expect(text).toContain(`Asymmetry: 0.5`)
  const label = () => dom.querySelector(`.atom-label`)?.textContent
  expect(label()).toContain(`7 ppm`)
  // Auto and fixed scales follow the slider together, without changing the readout.
  flush_set(state, { atom_radius: 2 * DEFAULTS.structure.atom_radius })
  expect(shell_diameters(rings)).toEqual([2])
  expect(shell_diameters(overlay)).toEqual([12])
  expect(label()).toContain(`7 ppm`)
  const principal = state.site_tensor
  if (!principal?.overlays) throw new Error(`Missing overlay`)
  principal.show_rings = false
  flushSync()
  expect(rings.material).toMatchObject({ visible: false })
  expect(overlay.material).toMatchObject({ visible: true })
  principal.show_shell = true
  principal.overlays[0].hidden_elements = [`C`]
  flushSync()
  expect(rings.material).toMatchObject({ visible: true })
  expect(overlay.count).toBe(0)
  expect(sphere_count(scene)).toBe(1)
  expect(doc_query(`[role="tooltip"]`).textContent).not.toContain(`efg`)
  principal.overlays = []
  flushSync()
  expect(meshes_of(scene, InstancedMesh)).toHaveLength(1)
  const atom_size = () => meshes_of(scene, AtomInstances)[0].positions.getW(0)
  const size = atom_size()
  principal.hidden_elements = [`C`]
  flushSync()
  expect(meshes_of(scene, InstancedMesh)).toHaveLength(0)
  expect(atom_size()).toBe(size)
  principal.hidden_elements = []
  flushSync()
  // Trajectory files can use the same name for a scalar in a later frame.
  const original = state.structure
  flush_set(state, { structure: { sites: [{ ...site, properties: { shielding: 3 } }] } })
  expect(label()).toBeUndefined()
  expect(meshes_of(scene, InstancedMesh).some((mesh) => mesh.count > 0)).toBe(false)
  flush_set(state, { structure: original })
  expect(label()).toContain(`7 ppm`)
  expect(meshes_of(scene, InstancedMesh)[0].count).toBe(1)
})

test(`ethanol atoms and EFG shells scale together across the full radius range`, () => {
  const structure = parse_magres(read_maybe_gz(`src/site/tensors/ethanol.magres.gz`))
  const state = $state<SceneProps>({
    atom_radius: DEFAULTS.structure.atom_radius,
    same_size_atoms: false,
  })
  const axes = vi.spyOn(tensor_module, `site_tensor_axes`)
  const { scene } = mount_structure(
    {
      structure,
      site_tensor: { key: `electric_field_gradient`, element_scales: { H: 3, C: 9 } },
      show_bonds: `never`,
    },
    state,
  )
  const [shells] = meshes_of(scene, InstancedMesh)
  const initial = shell_diameters(shells)
  expect(initial).toHaveLength(9)
  axes.mockClear()
  for (const atom_radius of [0.1, 0.3, 1.05, 3]) {
    for (const same_size_atoms of [false, true]) {
      flush_set(state, { atom_radius, same_size_atoms })
      const [atoms] = meshes_of(scene, AtomInstances)
      const sizes = Array.from({ length: atoms.count }, (_, idx) => atoms.positions.getW(idx))
      // Six H, two C and one O. The multiplier is shared even in Same size mode.
      expect(sizes).toEqual(
        [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.7, 0.7, 0.6].map((base) =>
          Math.fround(atom_radius * 0.2 * (same_size_atoms ? 1 : base)),
        ),
      )
      expect(shells.count).toBe(sizes.length)
      for (const [idx, diameter] of shell_diameters(shells).entries()) {
        expect(diameter).toBeGreaterThan(sizes[idx])
        const expected = initial[idx] * (atom_radius / DEFAULTS.structure.atom_radius)
        // Each transform is rounded to Float32 once before measuring its longest axis.
        expect(Math.abs(diameter / expected - 1)).toBeLessThan(2 * 2 ** -23)
      }
    }
  }
  expect(axes).not.toHaveBeenCalled()
})

test(`editing atoms ghosts images in each tensor layer independently`, () => {
  const [base, image] = carbons_at(0, 2)
  image.provenance = { image_of: 0 }
  for (const site of [base, image])
    site.properties = { efg: IDENTITY_3X3, shielding: IDENTITY_3X3 }
  const state = $state<SceneProps>({
    measure_mode: `edit-atoms`,
    atom_opacity: 0.8,
    site_tensor: { key: `efg`, overlays: [{ key: `shielding`, opacity: 0 }] },
  })
  const { scene } = mount_structure(
    { structure: { sites: [base, image] }, show_bonds: `never` },
    state,
  )
  const shells = () => meshes_of(scene, InstancedMesh).map((mesh) => mesh.material)
  expect(shells()).toMatchObject([
    { opacity: 0.8, visible: true },
    { opacity: 0.4, visible: true },
    { opacity: 0.8, visible: false },
    { opacity: 0.4, visible: false },
  ])
  flush_set(state, { measure_mode: `distance` })
  expect(shells()).toMatchObject([
    { opacity: 0.8, visible: true },
    { opacity: 0.8, visible: false },
  ])
})

test(`EFG labels and isotope coupling follow the display unit without changing the geometry`, () => {
  // oxfmt-ignore
  const efg = [[-4, 0, 0], [0, 1, 0], [0, 0, 3]]
  const site = make_site(`O`, [0, 0, 0], [0, 0, 0], `O`, { efg: structuredClone(efg) })
  const state = $state<SceneProps>({
    structure: { sites: [site], properties: { tensor_units: { efg: `au` } } },
    site_tensor: { key: `efg`, label: `reduced_anisotropy`, scale: 0.1 },
    active_highlight_color: `#2563eb`,
    hovered_idx: 0,
    active_sites: [0],
  })
  const { scene, dom } = mount_structure({ show_bonds: `never` }, state)
  const [shell] = meshes_of(scene, InstancedMesh)
  const version = shell.instanceMatrix.version
  const label = () => dom.querySelector(`.atom-label`)?.textContent?.trim()
  const tooltip = () => doc_query(`[role="tooltip"]`).textContent.replaceAll(/\s+/g, ` `)
  expect(label()).toBe(`−4 a.u.`)
  expect(tooltip()).not.toContain(`MHz`)
  const layer = state.site_tensor
  if (!layer) throw new Error(`missing EFG`)
  layer.isotopes = { O: 16 }
  layer.label = `coupling`
  flushSync()
  expect(label()).toBeUndefined()
  expect(dom.isConnected).toBe(true)
  expect(tooltip()).toContain(`Vzz: −4 · ηQ: 0.5`)
  expect(tooltip()).not.toContain(`MHz`)
  layer.isotopes.O = 17
  layer.label = `asymmetry`
  flushSync()
  expect(label()).toBe(`0.5`)
  layer.label = `reduced_anisotropy`
  layer.efg_unit = `V/Å²`
  flushSync()
  expect(label()).toBe(`−388.7 V/Å²`)
  expect(tooltip()).toContain(`efg (V/Å²)`)
  expect(tooltip()).toContain(`Vzz: −388.69 · ηQ: 0.5 · CQ (17O): 24.04 MHz`)
  layer.efg_unit = `a.u.`
  layer.label = `coupling`
  flushSync()
  expect(label()).toBe(`24.04 MHz`)
  layer.quadrupole_moments = { O: { 17: 25.58 } }
  flushSync()
  expect(label()).toBe(`−24.04 MHz`)
  flush_set(state, { tooltip: false })
  const parameters = vi.spyOn(tensor_module, `tensor_parameters`)
  flush_set(state, { site_tensor: { ...layer, show_axes: true, axis_color: `sign` } })
  expect(parameters).not.toHaveBeenCalled()
  expect(shell.instanceMatrix.version).toBe(version)
  expect(site.properties.efg).toEqual(efg)
})

test(`tensor selection updates the mesh, signed tooltip and thermal state together`, () => {
  const [site] = carbons_at(0)
  // oxfmt-ignore
  site.properties = {
    efg: [[-4, 0, 0], [0, 1, 0], [0, 0, 3]],
    shielding: [[10, 0, 0], [0, 14, 0], [0, 0, 12]],
    adp_U_cart: [[0.01, 0, 0], [0, 0.04, 0], [0, 0, 0.09]],
  }
  const state = $state<SceneProps>({
    site_tensor: { key: `efg`, scale: 0.5, convention: `increasing` },
    show_atoms: true,
    hovered_idx: 0,
    active_sites: [0],
    active_highlight_color: `#2563eb`,
  })
  const { scene } = mount_structure(
    { structure: { sites: [site] }, show_thermal_ellipsoids: true, show_bonds: `never` },
    state,
  )
  const lengths = () => {
    const [mesh] = meshes_of(scene, InstancedMesh)
    if (!mesh) return []
    const matrix = new Matrix4()
    mesh.getMatrixAt(0, matrix)
    return new Vector3().setFromMatrixScale(matrix).toArray()
  }
  const tooltip_text = () => doc_query(`[role="tooltip"]`).textContent.replaceAll(/\s+/g, ` `)
  expect(lengths()).toEqual([2, 0.5, 1.5])
  expect(sphere_count(scene)).toBe(1)
  const [shell] = meshes_of(scene, InstancedMesh)
  expect(shell.material).toMatchObject({ transparent: true, depthWrite: false })
  const shell_rgb = () => shell.getColorAt(0, new Color()).toArray()
  expect(shell_rgb()).toEqual(css_to_linear_rgb(TENSOR_SHELL_COLOR).map(Math.fround))
  const chips = () => [
    ...document.querySelectorAll<HTMLElement>(`.principal-values .color-key`),
  ]
  // chip text as shown: markup line breaks collapse to one space
  const chip_texts = () =>
    chips().map((chip) => chip.textContent.replaceAll(/\s+/g, ` `).trim())
  expect(tooltip_text()).toContain(`Vzz: −4 · ηQ: 0.5`)
  expect(tooltip_text()).not.toContain(`Isotropic`)
  expect(chip_texts()).toEqual([`X −4`, `Y 1`, `Z 3`])
  expect(scene.getObjectByProperty(`isLineSegments2`, true)).toBeUndefined()
  flush_set(state, {
    site_tensor: {
      key: `efg`,
      scale: 0.25,
      convention: `increasing`,
      show_axes: true,
      color: `#ff00ff`,
    },
  })
  expect(shell_rgb()).toEqual([1, 0, 1])
  expect(lengths()).toEqual([1, 0.25, 0.75])
  const axes = scene.getObjectByProperty(`isLineSegments2`, true)
  if (!(axes instanceof LineSegments2)) throw new TypeError(`Expected principal axes`)
  const version = shell.instanceMatrix.version
  flush_set(state, { site_tensor: { ...state.site_tensor, key: `efg`, opacity: 0 } })
  expect(shell.material).toMatchObject({ visible: false })
  expect(shell.instanceMatrix.version).toBe(version)
  expect(sphere_count(scene)).toBe(1)
  expect(axes.visible).toBe(true)
  flush_set(state, {
    site_tensor: {
      ...state.site_tensor,
      key: `efg`,
      opacity: 1,
      element_colors: { C: `#00ff00` },
    },
  })
  expect(shell.material).toMatchObject({ visible: true })
  expect(shell_rgb()).toEqual([0, 1, 0])
  const rows = (name: string) => {
    const attribute = axes.geometry.getAttribute(name)
    return Array.from({ length: axes.geometry.instanceCount }, (_unused, idx) =>
      new Vector3().fromBufferAttribute(attribute, idx).toArray(),
    )
  }
  // oxfmt-ignore
  expect(rows(`instanceStart`)).toEqual([[-1, 0, 0], [0, -0.25, 0], [0, 0, -0.75]])
  // oxfmt-ignore
  expect(rows(`instanceEnd`)).toEqual([[1, 0, 0], [0, 0.25, 0], [0, 0, 0.75]])
  expect(axes.material).toMatchObject({ depthTest: true, depthWrite: false })
  const rgb = AXIS_COLORS.map(([, css]) => css)
  expect(rows(`instanceColorStart`)).toEqual(
    rgb.map((css) => css_to_linear_rgb(css).map(Math.fround)),
  )
  const chip_colors = () => chips().map((chip) => chip.style.getPropertyValue(`--key-color`))
  expect(chip_colors()).toEqual(rgb)
  flush_set(state, { site_tensor: { ...state.site_tensor, key: `efg`, convention: `nqr` } })
  expect(lengths()).toEqual([0.25, 0.75, 1])
  expect(chip_texts()).toEqual([`X 1`, `Y 3`, `Z −4`])
  expect(chip_colors()).toEqual(rgb)
  const before_recolor = shell.instanceMatrix.version
  flush_set(state, { site_tensor: { ...state.site_tensor, key: `efg`, axis_color: `sign` } })
  const { positive, negative } = TENSOR_AXIS_COLORS
  expect(shell.instanceMatrix.version).toBe(before_recolor)
  expect(chip_colors()).toEqual([positive, positive, negative])
  expect(rows(`instanceColorStart`)).toEqual(
    [positive, positive, negative].map((css) => css_to_linear_rgb(css).map(Math.fround)),
  )
  flush_set(state, {
    site_tensor: { key: `shielding`, show_axes: true, anisotropy_only: true },
  })
  expect(scene.getObjectById(axes.id)).toBe(axes)
  expect(axes.geometry.instanceCount).toBe(2)
  expect(lengths()).toEqual([0.5, Math.fround(0.0005), 0.5])
  expect(tooltip_text()).toContain(`Deviations:`)
  expect(chip_texts()).toEqual([`X −2`, `Y 0`, `Z 2`])
  expect(tooltip_text()).toContain(`Isotropic: 12`)
  flush_set(state, { site_tensor: { key: `shielding` } })
  expect(axes.visible).toBe(false)
  flush_set(state, { show_atoms: false })
  expect(lengths()).toEqual([])
  flush_set(state, { show_atoms: true, site_tensor: { key: `missing`, scale: 1 } })
  expect(sphere_count(scene)).toBe(1)
  expect(chips()).toHaveLength(0)
  flush_set(state, { site_tensor: undefined })
  expect(sphere_count(scene)).toBe(0)
  expect(meshes_of(scene, InstancedMesh)[0].material).toMatchObject({
    transparent: false,
    depthWrite: true,
  })
  expect(lengths()).toEqual(
    [0.1, 0.2, 0.3].map((val) => Math.fround(val * 1.5381722544550522)),
  )
})

test.each([
  [128, undefined, 48],
  [129, undefined, 32],
  [513, undefined, 20],
  [2, 12, 12],
  [513, 40, 40],
] as const)(
  `%i sites with detail %s draw %i segments on both spheres and tensors`,
  (count, sphere_segments, expected) => {
    const sites = carbons_at(...Array.from({ length: count }, (_unused, idx) => idx))
    // oxfmt-ignore
    sites[0].properties.efg = [[1, 0, 0], [0, -2, 0], [0, 0, 1]]
    const { scene } = mount_structure({
      structure: { sites },
      site_tensor: { key: `efg` },
      sphere_segments,
      show_bonds: `never`,
      show_polyhedra: `never`,
    })
    const [atoms] = meshes_of(scene, AtomInstances)
    const [ellipsoids] = meshes_of(scene, InstancedMesh)
    for (const mesh of [atoms, ellipsoids])
      expect(mesh.geometry.getAttribute(`position`).count).toBe((expected + 1) ** 2)
  },
)

// THREE.Color cannot parse the default CSS-variable color: it warned and kept the old color
test(`active-site highlights resolve the CSS color token where the canvas sits`, () => {
  const warn = vi.spyOn(console, `warn`)
  const state = $state({ active_sites: [] as number[] })
  const { canvas, scene } = mount_carbon(state)
  const host = document.createElement(`div`)
  host.style.setProperty(`--struct-active-highlight-color`, `rgb(255, 0, 0)`)
  host.append(canvas)
  document.body.append(host)
  flush_set(state, { active_sites: [0] })
  const highlight = site_highlight(scene)
  expect(highlight?.material).toMatchObject({ color: new Color(0xff0000), depthTest: true })
  expect(highlight?.geometry).toMatchObject({
    parameters: { widthSegments: 48, heightSegments: 48 },
  })
  expect(warn.mock.calls.flat().join(` `)).not.toContain(`Unknown color model`)
})

// Stepping a series carries the camera by the offset its orbit pivot moved (cell center or
// center of mass). A new series, a fixed-cell MD frame, edits and camera flights leave it; an
// orbit defers it to its end. It follows the live camera (auto-rotate doesn't sync props). A
// cell that outgrew the view is reframed along the live view direction; an NPT-sized step
// keeps the zoom, and a hidden viewer only follows.
type FollowStep = {
  site_tensor?: SceneProps[`site_tensor`]
  from?: AnyStructure
  to: AnyStructure
  series?: string
  measure_mode?: MeasureMode
  orbiting?: boolean
  live?: Vec3
  clear_target?: boolean
  flight?: boolean
  zoom?: number // scales the live orthographic zoom first (< 1: the user zoomed out)
  projection?: CameraProjection
  hidden?: boolean // the viewer shrinks to 0x0 before the step
  direction?: Vec3 // the camera_direction prop, the view the initial zoom was fitted along
}
const follow_crystal = (edge: number, moved = false): AnyStructure =>
  make_crystal(edge, [[`Fe`, [moved ? 0.3 : 0, 0, 0]]])
// the 4 Å cell doubled along one axis
const doubled_along = (axis: number): AnyStructure =>
  make_crystal(
    [0, 1, 2].map((row) =>
      [0, 1, 2].map((col) => (row !== col ? 0 : row === axis ? 8 : 4)),
    ) as [Vec3, Vec3, Vec3],
    [[`Fe`, [0, 0, 0]]],
  )
const oxygen_dimer = (x_coord: number): AnyStructure => ({
  sites: [x_coord, x_coord + 1].map((x_pos) => make_site(`O`, [0, 0, 0], [x_pos, 0, 0], `O`)),
})
const tensor_atom = (position: number, size: number) => {
  const [site] = carbons_at(position)
  // oxfmt-ignore
  site.properties.efg = [[-size, 0, 0], [0, size / 2, 0], [0, 0, size / 2]]
  return { sites: [site] }
}
// oxfmt-ignore
test.each<[string, FollowStep, Vec3 | `reframe`]>([
  [`a new cell in the series`, { to: follow_crystal(4.2) }, [0.1, 0.1, 0.1]],
  [`a fixed-cell MD frame`, { to: follow_crystal(4, true) }, [0, 0, 0]],
  [`a new series`, { to: follow_crystal(4.2), series: `other` }, [0, 0, 0]],
  [`an atom edit`, { to: follow_crystal(4.2), measure_mode: `edit-atoms` }, [0, 0, 0]],
  [`a new cell mid-orbit`, { to: follow_crystal(4.2), orbiting: true }, [0.1, 0.1, 0.1]],
  [`a new cell while auto-rotating`, { to: follow_crystal(4.2), live: [2, 2, 14] }, [0.1, 0.1, 0.1]],
  [`a new cell after the target was cleared`, { to: follow_crystal(4.2), clear_target: true }, [0.1, 0.1, 0.1]],
  [`a new cell during a camera flight`, { to: follow_crystal(4.2), flight: true }, [0, 0, 0]],
  [`a molecule of the same size`, { from: oxygen_dimer(0), to: oxygen_dimer(5) }, [5, 0, 0]],
  [`a larger tensor at a moved site`, { from: tensor_atom(0, 1), to: tensor_atom(3, 5), site_tensor: { key: `efg`, scale: 1 } }, `reframe`],
  [`a cell far larger than the fit`, { to: follow_crystal(12), live: [2, 14, 2] }, `reframe`],
  [`hidden shell`, { from: tensor_atom(0, 1), to: tensor_atom(3, 5), site_tensor: { key: `efg`, scale: 1, opacity: 0 } }, [3, 0, 0]],
  [`axes only`, { from: tensor_atom(0, 1), to: tensor_atom(3, 5), site_tensor: { key: `efg`, scale: 1, opacity: 0, show_axes: true } }, `reframe`],
  // a 2x2x2 supercell overflows the fitted view, unless the user had zoomed out to fit it; an
  // NPT-sized step keeps a zoomed-in view, and a hidden (0x0) viewer only follows
  [`a doubled cell`, { to: follow_crystal(8), live: [2, 14, 2] }, `reframe`],
  [`a doubled cell in perspective`, { to: follow_crystal(8), live: [2, 14, 2], projection: `perspective` }, `reframe`],
  [`a doubled cell in a zoomed-out view`, { to: follow_crystal(8), zoom: 0.3 }, [2, 2, 2]],
  [`a 5% larger cell in a zoomed-in view`, { to: follow_crystal(4.2), zoom: 2 }, [0.1, 0.1, 0.1]],
  [`a doubled cell in a hidden viewer`, { to: follow_crystal(8), hidden: true }, [2, 2, 2]],
  // measured along the live view: doubling the axis looked down (c, or the up axis b) grows
  // nothing on screen; doubling c seen from the side, after a fit looking down c, overflows
  [`a cell doubled along the line of sight`, { to: doubled_along(2), live: [2, 2, 14] }, [0, 0, 2]],
  [`a cell doubled along the up axis seen down it`, { to: doubled_along(1), live: [2, 14, 2] }, [0, 2, 0]],
  [`a cell doubled across an orbited view`,
    { to: doubled_along(2), live: [14, 2, 2], direction: [0, 0, 1] }, `reframe`],
])(`camera follow on %s`, (_label, step, offset) => {
  const pose: { target: Vec3; position: Vec3 } = { target: [2, 2, 2], position: [12, 7, 9] }
  const state = $state<SceneProps>({
    structure: step.from ?? follow_crystal(4),
    series_key: `series`,
    measure_mode: `distance`,
    camera_is_moving: false,
    camera_target: pose.target,
    camera_position: pose.position,
    camera: undefined,
    width: 800,
    height: 600,
  })
  const projection = step.projection ?? `orthographic`
  const { canvas } = mount_structure(
    { show_bonds: `never`, camera_projection: projection, camera_direction: step.direction, site_tensor: step.site_tensor },
    state,
  )
  expect(state.camera_target).toEqual(pose.target)
  if (step.live) state.camera?.position.set(...step.live)
  if (step.zoom && state.camera instanceof OrthographicCamera) state.camera.zoom *= step.zoom
  // Å per pixel at the target: an orthographic zoom's inverse, a perspective camera's distance
  const view_scale = () =>
    state.camera instanceof OrthographicCamera
      ? 1 / state.camera.zoom
      : (state.camera?.position.distanceTo(
          new Vector3(...(state.camera_target ?? pose.target)),
        ) ?? Number.NaN)
  const scale_before = view_scale()
  if (step.hidden) Object.assign(state, { width: 0, height: 0 })
  if (step.clear_target) flush_set(state, { camera_target: undefined })
  if (step.flight) {
    const lease = camera_flight_registry.get(canvas)?.begin()
    onTestFinished(() => lease?.restore())
  }
  Object.assign(state, {
    structure: step.to,
    series_key: step.series ?? state.series_key,
    measure_mode: step.measure_mode ?? state.measure_mode,
    camera_is_moving: step.orbiting ?? false,
  })
  flushSync()
  if (step.orbiting) {
    expect(state.camera_target).toEqual(pose.target)
    flush_set(state, { camera_is_moving: false })
  }
  const { camera_target, camera_position } = state
  if (!camera_target || !camera_position) throw new Error(`Missing camera target or position`)
  if (offset === `reframe`) {
    const { center } = camera_fit.structure_fit_frame(step.to, {
      atom_radius_scale: DEFAULTS.structure.atom_radius,
    })
    const view = camera_position.map((coord: number, axis: number) => coord - camera_target[axis])
    expect(camera_target).toEqual(center.map((coord) => expect.closeTo(coord, 9)))
    // along the live view, not the prop one, backed off past the new cell
    const live = (step.live ?? pose.position).map((coord, axis) => coord - pose.target[axis])
    const unit = (vec: number[]) => vec.map((coord) => coord / Math.hypot(...vec))
    expect(unit(view)).toEqual(unit(live).map((coord) => expect.closeTo(coord, 9)))
    expect(Math.hypot(...view)).toBeGreaterThan(8)
    expect(view_scale()).toBeGreaterThan(scale_before) // zoomed out to fit
    if (step.site_tensor) expect(view_scale()).toBe(1 / (600 / (10 * camera_fit.DEFAULT_FIT_PADDING)))
    return
  }
  const shifted = (vec: Vec3) => vec.map((coord, axis) => coord + offset[axis])
  expect(camera_target).toEqual(shifted(pose.target).map((coord) => expect.closeTo(coord, 9)))
  expect(camera_position).toEqual(
    shifted(step.live ?? pose.position).map((coord) => expect.closeTo(coord, 9)),
  )
})

// An external supercell's unit_cell_idx points into a cell the scene never sees, while
// displacements index base_structure: following it drew no arrow for the moved atom
test.each([
  [`following unit_cell_idx`, undefined, 0],
  [`the host's base-index rule`, (_site: Site, site_idx: number) => site_idx, 1],
])(
  `displacement arrows of an external supercell with %s`,
  (_name, to_base_site_idx, n_arrows) => {
    const reference = carbon_crystal(10, [0, 0, 0], [0.5, 0, 0])
    const sites = reference.sites.map((site, idx) => ({
      ...site,
      xyz: [site.xyz[0] + idx * 0.3, site.xyz[1], site.xyz[2]] as Vec3,
      provenance: { unit_cell_idx: 0 },
    }))
    const tiled = { ...reference, sites }
    const { scene } = mount_structure({
      structure: tiled,
      base_structure: tiled,
      reference_structure: reference,
      show_displacement_arrows: true,
      to_base_site_idx,
    })
    const arrow_counts = meshes_of(scene, ArrowMesh).map((mesh) => mesh.count)
    expect(Math.max(0, ...arrow_counts)).toBe(n_arrows)
  },
)

test.each([`orthographic`, `perspective`] as const)(
  `%s far plane includes a tensor larger than the entire molecule`,
  (camera_projection) => {
    const { camera } = mount_structure({
      structure: tensor_atom(0, 300),
      site_tensor: { key: `efg`, scale: 1 },
      camera_projection,
      width: 800,
      height: 600,
    })
    const { current } = camera
    if (!(current instanceof OrthographicCamera || current instanceof PerspectiveCamera))
      throw new TypeError(`Expected a projection camera`)
    expect(current.far).toBeGreaterThan(current.position.length() + 300)
  },
)

// The far plane is sized from the cell edges (15 A for a 10 A cube -> far 1500). A lattice
// passed without a/b/c made it NaN, clipping every vertex to a blank canvas.
test.each([`full lattice params`, `matrix only`])(`camera far plane from a %s`, (label) => {
  const { lattice, ...crystal } = make_crystal(10, [[`C`, [0, 0, 0]]])
  const { matrix, pbc } = lattice
  const structure = {
    ...crystal,
    lattice: label === `matrix only` ? { matrix, pbc } : lattice,
  }
  const { camera } = mount_structure({ structure })
  if (!(camera.current instanceof OrthographicCamera))
    throw new TypeError(`expected the default orthographic camera`)
  expect(camera.current.far).toBe(1500)
})
