import type { AnyStructure, Crystal, ElementSymbol, Site } from '#lib'
import type { Vec2, Vec3 } from '#lib/math.ts'
import * as struct_utils from '#lib/structure/index.ts'
import type { StructureFitOpts } from '#lib/structure/index.ts'
import {
  camera_needs_fit,
  camera_position_for_target,
  DEFAULT_FIT_PADDING,
  DEFAULT_STRUCTURE_VIEWS,
  default_vector_configs,
  FIT_ZOOM_REF_PX,
  get_structure_vector_keys,
  is_vector_key,
  ortho_zoom_for_extent,
  perspective_distance_for_extent,
  structure_fit_frame,
  try_parse_vec3,
  vector_category,
  vector_display_defaults,
  VECTOR_PALETTE,
} from '#lib/structure/index.ts'
import { neighbor_query } from '#lib/structure/neighbor-list.ts'
import { applies_to_structure } from '#lib/structure/settings.ts'
import {
  make_site as create_site,
  numeric_sites,
  snapshot_topologies,
} from '#lib/structure/site.ts'
import { generate_lattice_points } from '#lib/structure/supercell.ts'
import { structures } from '#site/structures.ts'
import { assert, describe, expect, test, vi } from 'vite-plus/test'
import { cubic_matrix, make_crystal } from '../test-fixtures.ts'
import {
  create_numeric_md_frame,
  encode_frame,
  FrameView,
  materialize_frame,
} from '#lib/trajectory/frame.ts'
import { max_abs_error, max_rel_error } from '../numeric-helpers.ts'

type RefData = { amounts: Record<string, number>; density: number; center_of_mass: Vec3 }
// oxfmt-ignore
const ref_data: Record<string, RefData> = {
  'mp-1': { amounts: { Cs: 2 }, density: 1.8019302505603234, center_of_mass: [1.564, 1.564, 1.564] },
  'mp-2': { amounts: { Pd: 4 }, density: 11.759135742447171, center_of_mass: [0.979, 0.979, 0.979] },
  'mp-1234': { amounts: { Lu: 8, Al: 16 }, density: 6.63, center_of_mass: [3.119, 3.119, 3.119] },
  'mp-30855': { amounts: { U: 2, Pt: 6 }, density: 19.14, center_of_mass: [3.535, 3.535, 3.535] },
  'mp-756175': { amounts: { Zr: 16, Bi: 16, O: 56 }, density: 7.457890165317997, center_of_mass: [5.261, 5.261, 5.261] },
  'mp-1229155': { amounts: { Ag: 4, Hg: 4, S: 4, Br: 1, Cl: 3 }, density: 6.107930572082895, center_of_mass: [2.216, 3.594, 6.502] },
  'mp-1229168': { amounts: { Al: 54, Fe: 4, Ni: 8 }, density: 3.6567149052096903, center_of_mass: [1.802, 2.991, 12.542] },
}

describe.each(structures)(`structure-utils`, (structure) => {
  const { id: identifier } = structure
  const expected = identifier ? ref_data[identifier] : undefined

  test(`element counts, density, and ref-data properties`, () => {
    const counts = struct_utils.get_element_counts(structure)
    for (const [element, count] of Object.entries(counts)) {
      expect(element, identifier).toMatch(/^[A-Z][a-z]{0,2}$/)
      expect(count, `${identifier}: ${element}`).toBeGreaterThan(0)
      expect(Number.isInteger(count), `${identifier}: ${element}`).toBe(true)
    }
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
    expect(total, identifier).toBe(structure.sites.length)
    const density = struct_utils.get_density(structure)
    if (structure.lattice) {
      // Physical sanity: 0.01 g/cm³ (aerogels) to 30 g/cm³ (beyond osmium)
      expect(density, `${identifier}: density`).toBeGreaterThan(0.01)
      expect(density, `${identifier}: density`).toBeLessThan(30)
      expect(Number.isFinite(density), `${identifier}: density finite`).toBe(true)
    } else {
      expect(density === 0 || Number.isNaN(density), `${identifier}: no-lattice density`).toBe(
        true,
      )
    }
    if (!expected) return
    expect(counts, identifier).toStrictEqual(expected.amounts)
    expect(density, identifier).toBeCloseTo(expected.density, 3)
    const com = struct_utils.get_center_of_mass(structure)
    expect(
      com?.map((val) => Math.round(val * 1e3) / 1e3),
      `${identifier} center_of_mass`,
    ).toStrictEqual(expected.center_of_mass)
  })
})

test.each([
  [`always`, true, true],
  [`never`, false, false],
  [`crystals`, true, false],
  [`molecules`, false, true],
] as const)(`resolves %s visibility for crystals and molecules`, (when, crystal, molecule) => {
  expect(applies_to_structure(when, true)).toBe(crystal)
  expect(applies_to_structure(when, false)).toBe(molecule)
})

describe(`numeric composition`, () => {
  const [positions, numbers] = [Float64Array.of(0, 0, 0, 1, 1, 1), Uint8Array.of(14, 32)]
  const [cell, pbc] = [cubic_matrix(20), [false, false, false] as const]
  const frame = create_numeric_md_frame(positions, numbers, cell, pbc, 0, {}, [])

  test(`element counts and density exclude periodic images without materializing sites`, () => {
    const structure = materialize_frame(frame).structure
    structure.sites.push({ ...structure.sites[0], provenance: { image_of: 0 } })
    expect(struct_utils.get_element_counts(structure)).toStrictEqual({ Si: 1, Ge: 1 })
    const view = new FrameView()
    const identity = snapshot_topologies.get(view.update(frame).structure)
    // Imported provenance-named columns remain ordinary data, including partial columns.
    for (const indices of [undefined, [1], [NaN, -1], [], undefined]) {
      const snapshot = {
        ...frame,
        scalar_columns: indices ? { orig_site_idx: Float64Array.from(indices) } : undefined,
      }
      const numeric = view.update(snapshot).structure as Crystal
      const columns = numeric_sites.get(numeric)
      if (!columns) throw new Error(`Expected numeric sites`)
      const materialize = vi.spyOn(columns, `materialize`)
      const reference = materialize_frame(snapshot).structure as Crystal
      expect(snapshot_topologies.get(numeric)).toBe(identity)
      expect(struct_utils.get_element_counts(numeric)).toStrictEqual({ Si: 1, Ge: 1 })
      for (const calculate of [
        struct_utils.get_density,
        struct_utils.get_element_counts,
        struct_utils.characteristic_atom_spacing,
      ])
        expect(calculate(numeric)).toStrictEqual(calculate(reference))
      expect(materialize).not.toHaveBeenCalled()
    }
  })

  test.each([0, 119, 255])(
    `rejects invalid atomic number %i with source provenance properties`,
    (atomic_number) => {
      for (const scalar_columns of [undefined, { orig_site_idx: Float64Array.of(0, 0) }]) {
        const structure = new FrameView().update({
          ...frame,
          sites: Uint8Array.of(14, atomic_number),
          scalar_columns,
        }).structure as Crystal
        for (const calculate of [
          struct_utils.get_element_counts,
          struct_utils.get_density,
          struct_utils.get_center_of_mass,
        ])
          expect(() => calculate(structure)).toThrow(
            `Invalid atomic number ${atomic_number} at site 2`,
          )
      }
    },
  )
})

describe(`get_center_of_mass`, () => {
  test.each([1, 128])(`reads %i numeric sites without materializing records`, (count) => {
    const positions = Float64Array.from(
      { length: count * 3 },
      (_unused, idx) => Math.sin(idx) * (idx % 2 ? 1e8 : 1e-8),
    )
    const numbers = Uint8Array.from({ length: count }, (_unused, idx) => [1, 8, 14][idx % 3])
    const frame = create_numeric_md_frame(positions, numbers, undefined, undefined, 0, {}, [])
    const expected = struct_utils.get_center_of_mass(materialize_frame(frame).structure)
    const structure = new FrameView().update(frame).structure
    Object.defineProperty(structure, `sites`, {
      get: () => {
        throw new Error(`Unexpected materialization`)
      },
    })
    const actual = struct_utils.get_center_of_mass(structure)
    assert(actual && expected)
    expect(actual).toStrictEqual(expected)
  })

  // [element, occupancy, xyz] per site
  const create_simple_structure = (sites: [ElementSymbol, number, Vec3][]): AnyStructure => ({
    sites: sites.map(([element, occu, xyz], idx) =>
      create_site(element, xyz, xyz, `${element}${idx + 1}`, {}, occu),
    ),
  })

  // oxfmt-ignore
  test.each([
    [`equal occupancies`, [[`H`, 1, [0, 0, 0]], [`O`, 1, [2, 2, 2]], [`H`, 1, [4, 4, 4]]], [2, 2, 2]],
    [`weighted occupancies`, [[`H`, 0.5, [0, 0, 0]], [`O`, 2, [2, 2, 2]]], [1.969, 1.969, 1.969]],
    [`a single atom`, [[`H`, 1, [1, 2, 3]]], [1, 2, 3]],
    // null instead of [NaN, NaN, NaN] when nothing carries weight
    [`no site carrying weight`, [[`H`, 0, [1, 2, 3]]], null],
  ] satisfies [string, [ElementSymbol, number, Vec3][], Vec3 | null][])(
    `center of mass for %s`,
    (_desc, sites, expected) => {
      const result = struct_utils.get_center_of_mass(create_simple_structure(sites))
      if (expected === null) expect(result).toBeNull()
      else expected.forEach((val, idx) => expect(result?.[idx]).toBeCloseTo(val, 3))
    },
  )
})

// Content AABB framing (camera-fit.ts) — look-at center + padded sphere extent for zoom.
describe(`structure_fit_frame`, () => {
  const site = (element: ElementSymbol, xyz: Vec3): Site =>
    create_site(element, [0, 0, 0], xyz, element)
  const cubic = (value_a: number, sites: Site[]): AnyStructure => ({
    ...make_crystal(value_a, []),
    sites,
  })
  const extent = (...args: Parameters<typeof structure_fit_frame>) =>
    structure_fit_frame(...args).extent

  test.each([undefined, null, { sites: [] }])(`empty → extent 10 for %j`, (input) => {
    expect(extent(input)).toBe(10)
    structure_fit_frame(input).center[0] = 5
    expect(structure_fit_frame(input).center).toStrictEqual([0, 0, 0])
  })

  // spans are the [width, height] seen from the view: a 20 Å rod of bare atom centers
  // seen side-on, end-on (each span floors at 1 Å), and looking down the up vector, where
  // three's lookAt tips the view off-axis and puts screen right along +x
  const rod = { sites: [site(`H`, [-10, 0, 0]), site(`H`, [10, 0, 0])] }
  test.each([
    [`side-on`, [0, 0, 1], [20, 1]],
    [`end-on`, [1, 0, 0], [1, 1]],
    [`along up`, [0, 1, 0], [20, 1]],
  ] satisfies [string, Vec3, Vec2][])(`rod spans seen %s`, (_desc, view_dir, expected) => {
    const { spans, extent: fit } = structure_fit_frame(rod, { atom_radius_scale: 0, view_dir })
    expect(fit).toBeCloseTo(20 * DEFAULT_FIT_PADDING, 10)
    spans.forEach((span, axis) =>
      expect(span).toBeCloseTo(expected[axis] * DEFAULT_FIT_PADDING, 10),
    )
  })

  // the side-on rod zooms to fill a wide viewport, twice what its sphere allows
  test(`ortho zoom fits each span to its own viewport edge`, () => {
    const { spans, extent: fit } = structure_fit_frame(rod, {
      atom_radius_scale: 0,
      view_dir: [0, 0, 1],
    })
    const sphere_zoom = ortho_zoom_for_extent(fit, 800, 400, FIT_ZOOM_REF_PX)
    expect(ortho_zoom_for_extent(spans, 800, 400, FIT_ZOOM_REF_PX)).toBeCloseTo(
      2 * sphere_zoom,
      10,
    )
    expect(ortho_zoom_for_extent([20, 2], 800, 400, FIT_ZOOM_REF_PX)).toBeCloseTo(40, 10)
    expect(ortho_zoom_for_extent([2, 20], 800, 400, FIT_ZOOM_REF_PX)).toBeCloseTo(20, 10)
    expect(() => ortho_zoom_for_extent([10, 0], 800, 400, 10)).toThrow(/Invalid ortho fit/)
  })

  test(`molecule / cell framing`, () => {
    const diatomic = { sites: [site(`H`, [-1, 0, 0]), site(`H`, [1, 0, 0])] }
    const { center, extent: fit } = structure_fit_frame(diatomic)
    center.forEach((coord) => expect(coord).toBeCloseTo(0, 10))
    expect(extent(diatomic, { atom_radius_scale: 0 })).toBeCloseTo(2 * DEFAULT_FIT_PADDING, 10)
    expect(fit).toBeCloseTo(2 * (1 + 0.5 * 0.7) * DEFAULT_FIT_PADDING, 10) // H display radius 0.5 Å
    const pair = { sites: [site(`H`, [0, 0, 0]), site(`H`, [4, 0, 0])] }
    expect(structure_fit_frame(pair, { atom_radius_scale: 0 }).center).toStrictEqual([2, 0, 0])
    const value_a = 4.21
    const empty = structure_fit_frame(cubic(value_a, []), { atom_radius_scale: 0 })
    empty.center.forEach((coord) => expect(coord).toBeCloseTo(value_a / 2, 10))
    expect(empty.extent).toBeCloseTo(value_a * Math.sqrt(3) * DEFAULT_FIT_PADDING, 10)
    const with_atom = extent(cubic(value_a, [site(`Mg`, [0, 0, 0])]), {
      atom_radius_scale: 0.7,
    })
    expect(with_atom).toBeGreaterThan(empty.extent)
    expect(with_atom).toBeLessThan((value_a * Math.sqrt(3) + 2.1) * DEFAULT_FIT_PADDING * 1.2)
    const { sites: _dropped, ...no_sites } = cubic(2, [])
    expect(extent(no_sites as AnyStructure, { atom_radius_scale: 0 })).toBeCloseTo(
      2 * Math.sqrt(3) * DEFAULT_FIT_PADDING,
      10,
    )
  })

  const h_origin = { sites: [site(`H`, [0, 0, 0])] }
  const h_mg_site = {
    ...site(`H`, [0, 0, 0]),
    species: ([`H`, `Mg`] as const).map((element) => ({ element, occu: 0.5 })),
  }
  // oxfmt-ignore
  test.each([
    [`atom centers only`, { sites: [site(`Mg`, [-2, 0, 0]), site(`Mg`, [2, 0, 0])] }, { atom_radius_scale: 0 }, 4 * DEFAULT_FIT_PADDING],
    [`same_size unit radius`, h_origin, { same_size_atoms: true, atom_radius_scale: 2 }, 4 * DEFAULT_FIT_PADDING],
    [`atom larger than its tensor`, h_origin, { same_size_atoms: true, atom_radius_scale: 3, ellipsoids: [{ semi_axes: [0.2, 0.1, 0.5] }] }, 6 * DEFAULT_FIT_PADDING],
    [`site override`, h_origin, { site_radius_overrides: new Map([[0, 5]]), atom_radius_scale: 1 }, 10 * DEFAULT_FIT_PADDING],
    [`same_size ignores site override`, h_origin, { same_size_atoms: true, site_radius_overrides: new Map([[0, 5]]), atom_radius_scale: 1 }, 2 * DEFAULT_FIT_PADDING],
    [`unequal radii at opposite off-origin corners`, { sites: [site(`H`, [-100, 200, -300]), site(`Mg`, [100, 600, 300])] }, { atom_radius_scale: 1, site_radius_overrides: new Map([[0, 1], [1, 3]]) }, 2 * (Math.hypot(101, 201, 301) + 1) * DEFAULT_FIT_PADDING],
    [`occupancy-weighted disordered site`, { sites: [h_mg_site] }, { atom_radius_scale: 1, element_radius_overrides: { H: 1, Mg: 3 } }, 4 * DEFAULT_FIT_PADDING],
    // H draws at 0.5 Å instead of its 0.25 Å atomic radius; an override still wins
    [`hydrogen display radius`, h_origin, { atom_radius_scale: 4 }, 4 * DEFAULT_FIT_PADDING],
    [`hydrogen override below the display radius`, h_origin, { atom_radius_scale: 10, element_radius_overrides: { H: 0.2 } }, 4 * DEFAULT_FIT_PADDING],
  ] satisfies [string, AnyStructure, StructureFitOpts, number][])(
    `%s`,
    (_label, structure, opts, expected) => {
      expect(extent(structure, opts)).toBeCloseTo(expected, 10)
    },
  )

  // Spans past the fit padding of both the fitted spans and the live view (a supercell), or under
  // half of both, refit; a few % (an NPT cell) or the user's own zoom in or out keeps the zoom.
  // The 1x1x1 -> 2x1x1 / 1x1x2 spans are a real cubic cell's from the default oblique view.
  const fit: Vec2 = [8.43, 6.32]
  // oxfmt-ignore
  test.each([
    [`unchanged content`, fit, fit, fit, false],
    [`a 5% NPT step`, [8.85, 6.64], fit, fit, false],
    [`2x1x1 supercell`, [8.99, 7.1], fit, fit, true],
    [`1x1x2 supercell`, [9.67, 6.94], fit, fit, true],
    [`2x2x2 supercell in a view zoomed out 3x`, [16.9, 12.6], fit, [25.3, 19], false],
    [`a 5% NPT step in a view zoomed in 2x`, [8.85, 6.64], fit, [4.2, 3.2], false],
    [`2x2x2 supercell in a view zoomed in 2x`, [16.9, 12.6], fit, [4.2, 3.2], true],
    [`half the fit on one axis`, [4, 3.2], fit, fit, false],
    [`under half the fit on both axes`, [4.2, 3.1], fit, fit, true],
    [`under half the fit, but filling a zoomed-in view`, [4.2, 3.1], fit, [4.2, 3.2], false],
  ] satisfies [string, Vec2, Vec2, Vec2, boolean][])(
    `outgrows_view: %s`,
    (_label, spans, fitted, visible, expected) => {
      expect(struct_utils.outgrows_view(spans, fitted, visible)).toBe(expected)
    },
  )

  test(`follow_center moves target and position alike, keeping direction and distance`, () => {
    const pose = { target: [1.5, 1.5, 1.5] as Vec3, position: [11.5, 4.5, 9.5] as Vec3 }
    expect(struct_utils.follow_center(pose, [1.5, 1.5, 1.5], [2, 2, 4.5])).toStrictEqual({
      target: [2, 2, 4.5],
      position: [12, 5, 12.5],
    })
  })
})

describe(`camera helpers`, () => {
  test(`fits unset poses and re-fits changed camera views`, () => {
    expect(camera_needs_fit(undefined, undefined, `orthographic:`)).toBe(true)
    expect(camera_needs_fit([0, 0, 0], undefined, `orthographic:`)).toBe(false)
    expect(camera_needs_fit([10, 3, 8], undefined, `orthographic:`)).toBe(false)
    expect(camera_needs_fit([10, 3, 8], `orthographic:`, `perspective:1,0.3,0.8`)).toBe(true)
    expect(
      camera_needs_fit([10, 3, 8], `perspective:1,0.3,0.8`, `perspective:1,0.3,0.8`),
    ).toBe(false)
    expect(camera_needs_fit([10, 3, 8], `perspective:1,0.3,0.8`, `perspective:0,0,1`)).toBe(
      true,
    )
  })

  test.each([
    [`default`, undefined, [10, 3, 8]],
    [`zero → default`, [0, 0, 0] as Vec3, [10, 3, 8]],
    [`+X normalized`, [3, 0, 0] as Vec3, [10, 0, 0]],
  ])(`camera_position %s`, (_name, view_dir, expected) => {
    expect(camera_position_for_target([0, 0, 0], 10, view_dir)).toStrictEqual(expected)
  })

  // Last two rows are reciprocal-space extents (any cell wider than ~12 A): clamping the
  // divisor at 1 froze the zoom below extent 1 instead of letting it keep rising.
  test.each([
    [10, 800, 400, FIT_ZOOM_REF_PX, 40],
    [8, 500, 500, FIT_ZOOM_REF_PX * 2, 125],
    [10, 460, 460, FIT_ZOOM_REF_PX, 46],
    [100, 200, 200, FIT_ZOOM_REF_PX, 2],
    [0.5, 800, 400, FIT_ZOOM_REF_PX, 800],
    [0.001, 800, 400, FIT_ZOOM_REF_PX, 400_000],
  ] as const)(`ortho_zoom extent=%s %ix%i in=%i → %i`, (ext, wid, hgt, zoom_in, expected) => {
    expect(ortho_zoom_for_extent(ext, wid, hgt, zoom_in)).toBeCloseTo(expected, 10)
  })

  // one shared extent/viewport check, so a bad extent is rejected rather than clamped into
  // framing the scene against a constant
  // oxfmt-ignore
  test.each([
    [0, 400, 400], [-1, 400, 400], [Number.NaN, 400, 400], [Infinity, 400, 400],
    [10, 0, 400], [10, 400, 0], [10, -1, 400],
  ])(`both fits reject extent=%s viewport %sx%s`, (extent, width, height) => {
    expect(() => ortho_zoom_for_extent(extent, width, height, 10)).toThrow(/Invalid ortho fit/)
    expect(() => perspective_distance_for_extent(extent, width, height, 10)).toThrow(/persp/)
  })

  test.each([0, -1, 180, 200])(`perspective rejects fov %s`, (fov) =>
    expect(() => perspective_distance_for_extent(10, 400, 400, fov)).toThrow(/perspective/),
  )

  const vertical_half_fov = Math.PI / 36
  const tall_horizontal_half_fov = Math.atan(Math.tan(vertical_half_fov) / 2)
  test.each([
    [`square`, 400, 400, 10, 5 / Math.sin(vertical_half_fov)],
    [`wide`, 800, 400, 10, 5 / Math.sin(vertical_half_fov)],
    [`tall`, 400, 800, 10, 5 / Math.sin(tall_horizontal_half_fov)],
  ] as const)(
    `perspective distance uses limiting FOV for a %s viewport`,
    (_name, width, height, fov, expected) => {
      expect(perspective_distance_for_extent(10, width, height, fov)).toBeCloseTo(expected, 10)
    },
  )
})

describe(`is_vector_key`, () => {
  // a key is a vector key when it IS a known prefix or starts with `<prefix>_` (`forceful`
  // is a prefix without the underscore separator)
  // oxfmt-ignore
  test.each([
    [`force`, true], [`magmoms`, true], [`velocity`, true], [`force_DFT`, true],
    [`dipole_charge`, true], [`dipole_spin`, true], [`spins_down`, true], [`force_`, true],
    [`charge`, false], [`forceful`, false], [`my_force`, false], [``, false],
  ])(`is_vector_key(%s) = %s`, (key, expected) => {
    expect(is_vector_key(key)).toBe(expected)
  })
})

// Index tokens (l0, s1, m-1) name a component, the rest its category: one toggle each
describe(`vector_category`, () => {
  // oxfmt-ignore
  test.each([
    [`force`, `force`], [`force_DFT`, `force_DFT`], [`dipole_charge`, `dipole_charge`],
    [`spin_l0_norm`, `spin_norm`], [`spin_s0_l1_m-1`, `spin`], [`spin_s1_l2_m2`, `spin`],
    [`force_2`, `force_2`], // a bare number names a source, not a component
  ])(`vector_category(%s) = %s`, (key, expected) => {
    expect(vector_category(key)).toBe(expected)
  })

  test(`a category's components share one palette color`, () => {
    const keys = [`force`, `spin_s0_l0_m0`, `spin_s0_l1_m1`, `spin_l0_norm`]
    expect(
      Object.values(default_vector_configs(keys)).map(({ color }) => color),
    ).toStrictEqual([0, 1, 1, 2].map((idx) => VECTOR_PALETTE[idx]))
  })
})

describe(`try_parse_vec3`, () => {
  const np_array = (data: number[]) => ({ [`@module`]: `numpy`, [`@class`]: `array`, data })
  // finite 3-vectors pass through, finite scalars become z-vectors, anything else is null
  test.each([
    [`3-vector`, [1, 2, 3], [1, 2, 3]],
    [`zero vector`, [0, 0, 0], [0, 0, 0]],
    [`positive scalar`, 2.5, [0, 0, 2.5]],
    [`negative scalar`, -3.5, [0, 0, -3.5]],
    [`zero scalar`, 0, [0, 0, 0]],
    [`non-finite component`, [Infinity, 0, 0], null],
    [`NaN component`, [NaN, 0, 0], null],
    [`wrong-length array`, [1, 2], null],
    [`non-numeric value`, `high`, null],
    [`null`, null, null],
    [`undefined`, undefined, null],
    [`boolean`, true, null],
    [`nested array`, [[1, 0, 0]], null],
    [`object`, { nested: [1, 2, 3] }, null],
    [`non-finite scalar`, NaN, null],
    [`numpy array in pymatgen JSON`, np_array([1, 2, 3]), [1, 2, 3]],
    // pymatgen Magmom, expected from its global_moment
    [`Magmom`, { moment: np_array([1, 2, 3]), saxis: np_array([0, 0, 1]) }, [1, 2, 3]],
    [`Magmom along -z`, { moment: [1, 2, 3], saxis: [0, 0, -1] }, [-1, 2, -3]],
    [`scalar Magmom along -z`, { moment: -2, saxis: [0, 0, -3] }, [0, 0, 2]],
    [`tilted Magmom`, { moment: [1, 2, 3], saxis: [2, 2, 0] }, [0.5 ** 0.5, 12.5 ** 0.5, -1]],
    [`Magmom without saxis`, { moment: [1, 2, 3] }, null],
    [`Magmom with a zero saxis`, { moment: [1, 2, 3], saxis: [0, 0, 0] }, null],
  ])(`%s`, (_label, value, expected) => {
    const close = expected?.map((val) => expect.closeTo(val, 12)) ?? null
    expect(try_parse_vec3(value)).toStrictEqual(close)
  })
})

describe(`get_structure_vector_keys`, () => {
  const make_structure = (sites_props: Record<string, unknown>[]): AnyStructure => ({
    sites: sites_props.map((properties, idx) =>
      create_site(`Fe`, [0, 0, 0], [idx, 0, 0], `Fe${idx + 1}`, properties),
    ),
  })

  // oxfmt-ignore
  test.each([
    { desc: `unique keys across sites in priority order`, sites: [{ magmom: [0, 0, 1], force: [1, 0, 0] }, { force: [0, 1, 0] }], expected: [`force`, `magmom`] },
    { desc: `empty for structure without vectors`, sites: [{ charge: 1 }, {}], expected: [] },
    { desc: `deduplicates across sites`, sites: [{ force_DFT: [1, 0, 0], force_MLFF: [0.9, 0, 0] }, { force_DFT: [0, 1, 0], force_MLFF: [0, 0.9, 0] }, { force_DFT: [0, 0, 1] }], expected: [`force_DFT`, `force_MLFF`] },
    { desc: `union across heterogeneous sites`, sites: [{ force: [1, 0, 0] }, { magmom: [0, 0, 1] }, { spin_DFT: 0.5, force_MLFF: [0, 1, 0] }], expected: [`force`, `force_MLFF`, `magmom`, `spin_DFT`] },
    { desc: `skips sites with all-invalid vector values`, sites: [{ force: [NaN, 0, 0], magmom: `bad` }, { force: [1, 0, 0] }], expected: [`force`] },
    { desc: `prefixed keys alphabetically within prefix group`, sites: [{ force_MLFF: [0.9, 0, 0], force_DFT: [1, 0, 0], magmom: [0, 0, 1] }], expected: [`force_DFT`, `force_MLFF`, `magmom`] },
    { desc: `bare before prefixed of same type`, sites: [{ force_DFT: [1, 0, 0], force: [0, 1, 0] }], expected: [`force`, `force_DFT`] },
    { desc: `singular < prefixed < plural`, sites: [{ force: [1, 0, 0], forces: [0, 1, 0], force_DFT: [0, 0, 1] }], expected: [`force`, `force_DFT`, `forces`] },
    // A LAMMPS dump with vx/vy/vz + fx/fy/fz + q gets two arrow layers; charge is not one
    { desc: `velocity is a layer, ranked after force/magmom/spin`, sites: [{ velocity: [1, 0, 0], force: [0, 1, 0], charge: -0.5, spin: [0, 0, 1] }], expected: [`force`, `spin`, `velocity`] },
  ])(`$desc`, ({ sites, expected }) => {
    expect(get_structure_vector_keys(make_structure(sites))).toStrictEqual(expected)
  })
})

describe(`default_vector_configs`, () => {
  const config = (color: string | null, scale: number | null = null, visible = true) => ({
    visible,
    color,
    scale,
  })
  // oxfmt-ignore
  test.each([
    { desc: `single key gets null color (semantic coloring)`, keys: [`force`], expected: { force: config(null) } },
    { desc: `velocities use a smaller display scale`, keys: [`velocity`], expected: { velocity: config(null, 0.05) } },
    { desc: `multiple keys get distinct palette colors, only magmom drawn`, keys: [`force_DFT`, `force_MLFF`, `magmom`], expected: { force_DFT: config(VECTOR_PALETTE[0], null, false), force_MLFF: config(VECTOR_PALETTE[1], null, false), magmom: config(VECTOR_PALETTE[2]) } },
    { desc: `empty keys array returns empty object`, keys: [] as string[], expected: {} },
  ])(`$desc`, ({ keys, expected }) => {
    expect(default_vector_configs(keys)).toStrictEqual(expected)
  })

  // Only one layer draws by default: magmoms, else spins, else forces, else sort order.
  // A category draws all its components (spin_s0_l*_m*), not other spin categories.
  // oxfmt-ignore
  test.each([
    [[`force`, `magmom`, `spin`], [`magmom`]],
    [[`force`, `spins`, `velocity`], [`spins`]],
    [[`force`, `spin_s0_l0_m0`, `spin_s0_l1_m1`, `spin_l0_norm`], [`spin_s0_l0_m0`, `spin_s0_l1_m1`]],
    [[`force_MLFF`, `force_DFT`, `velocity`], [`force_DFT`]],
    [[`magmom_MLFF`, `magmom_DFT`, `force`], [`magmom_DFT`]],
    [[`magmoms`, `magmom_DFT`, `force`], [`magmoms`]],
    [[`velocity`, `dipole`], [`velocity`]],
  ])(`%j draws only %j`, (keys, expected_visible) => {
    const configs = default_vector_configs(keys)
    expect(keys.filter((key) => configs[key].visible)).toStrictEqual(expected_visible)
  })

  test(`palette wraps around for more keys than palette entries`, () => {
    const configs = default_vector_configs(
      Array.from({ length: 8 }, (_, idx) => `force_${idx}`),
    )
    expect(configs.force_6.color).toBe(VECTOR_PALETTE[6 % VECTOR_PALETTE.length])
    expect(configs.force_7.color).toBe(VECTOR_PALETTE[7 % VECTOR_PALETTE.length])
  })
})

const thin_arrow = {
  scale: 0.05,
  shaft_radius: 0.2,
  arrow_head_radius: 0.1,
  arrow_head_length: 0.1,
}
const unit_arrow = { scale: null, shaft_radius: 1, arrow_head_radius: 1, arrow_head_length: 1 }
test.each([
  [`force`, unit_arrow],
  [`velocity`, thin_arrow],
  [`velocities_mace`, thin_arrow],
  // case-sensitive like is_vector_key, which gates every key that reaches this
  [`VELOCITY`, unit_arrow],
])(`vector display defaults for %s`, (key, expected) => {
  expect(vector_display_defaults(key)).toStrictEqual(expected)
})

test(`DEFAULT_STRUCTURE_VIEWS is a 2x2 grid: 1 perspective + 3 orthographic views with unique labels and non-zero directions`, () => {
  expect(DEFAULT_STRUCTURE_VIEWS).toHaveLength(4)
  const projections = DEFAULT_STRUCTURE_VIEWS.map((view) => view.projection)
  expect(projections.filter((proj) => proj === `perspective`)).toHaveLength(1)
  expect(projections.filter((proj) => proj === `orthographic`)).toHaveLength(3)
  const labels = DEFAULT_STRUCTURE_VIEWS.map((view) => view.label)
  expect(new Set(labels).size).toBe(labels.length)
  for (const view of DEFAULT_STRUCTURE_VIEWS)
    expect(Math.hypot(...(view.direction ?? [0, 0, 0]))).toBeGreaterThan(0)
})

describe(`characteristic_atom_spacing`, () => {
  const { characteristic_atom_spacing } = struct_utils
  const nn_median = (structure: AnyStructure): number => {
    const dists = neighbor_query(structure, { k: 1 }).distances.toSorted()
    return dists[Math.floor(dists.length / 2)]
  }
  // An fcc gold cluster of `radius` Å sitting at `centre` in a cubic vacuum box. Nearest
  // neighbour 2.88 Å, so a correct spacing estimate lands near that whatever the box is.
  const gold_cluster = (box: number, centre: Vec3, radius = 5) => {
    const a_lat = 4.07
    // oxfmt-ignore
    const basis: Vec3[] = [[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]]
    const sites: [string, Vec3][] = []
    const reach = Math.ceil(radius / a_lat) + 1
    const extent = 2 * reach + 1
    for (const cell of generate_lattice_points([extent, extent, extent])) {
      for (const offset of basis) {
        const xyz = cell.map((coord, axis) => (coord - reach + offset[axis]) * a_lat)
        if (Math.hypot(...xyz) > radius) continue
        const abc = xyz.map((coord, axis) => {
          const frac = (coord + centre[axis]) / box
          return frac - Math.floor(frac)
        }) as Vec3
        sites.push([`Au`, abc])
      }
    }
    return make_crystal(box, sites)
  }

  test.each(structures.filter((structure) => `lattice` in structure))(
    `leaves filled cell $id at cube root of volume per atom`,
    (structure) => {
      expect(characteristic_atom_spacing(structure)).toBeCloseTo(
        Math.cbrt(structure.lattice.volume / structure.sites.length),
        12,
      )
    },
  )

  // Circular scanning must handle vacuum across the boundary and inside the cell.
  const box = 25.8
  test.each([
    [`centred`, [box / 2, box / 2, box / 2]],
    [`on a corner, wrapping every axis`, [0, 0, 0]],
    [`on a face, wrapping one axis`, [0, box / 2, box / 2]],
  ] satisfies [string, Vec3][])(`sees past the vacuum of a cluster %s`, (_name, centre) => {
    const cluster = gold_cluster(box, centre)
    const naive = Math.cbrt(cluster.lattice.volume / cluster.sites.length)
    const nearest_neighbor = nn_median(cluster)
    expect(nearest_neighbor).toBeCloseTo(2.878, 2) // fcc Au first shell, the spacing to recover
    expect(naive / nearest_neighbor).toBeGreaterThan(2) // what the plain cell volume claimed
    expect(characteristic_atom_spacing(cluster) / nearest_neighbor).toBeCloseTo(0.89, 1)
  })

  test.each([
    [`one gap`, 30, [0, 4, 8, 12], 12, 1, true],
    [`gap across the boundary`, 40, [12, 16, 20], 8, 0, true],
    [`two disconnected gaps`, 40, [0, 4, 20, 24], 8, 0, true],
    [`open boundaries`, 40, [0, 4, 36, 40], 40, 12, false],
    [`outside an open boundary`, 40, [0, 4, 76, 80], 80, 12, false],
    [`negative unwrapped coordinates`, 40, [-40, -36, 36, 40], 80, 12, false],
  ] as const)(
    `removes slab vacuum: %s`,
    (_name, height, layers, depth, precision, periodic) => {
      const sites = generate_lattice_points([5, 5, 1]).flatMap(([row, col]) =>
        layers.map((layer): [string, Vec3] => [`Al`, [row / 5, col / 5, layer / height]]),
      )
      // oxfmt-ignore
      const slab = make_crystal([[20, 0, 0], [0, 20, 0], [0, 0, height]], sites)
      slab.lattice.pbc = [true, true, periodic]
      const spacing = characteristic_atom_spacing(slab)
      const expected = Math.cbrt((20 * 20 * depth) / sites.length)
      // Binning moves each occupied boundary by at most height/64 Å; 4 Å layer gaps remain.
      expect(spacing).toBeCloseTo(expected, precision)
      expect(spacing / nn_median(slab)).toBeCloseTo(expected / 4, 1)
    },
  )

  // Hand-built sites may omit abc or contain NaN; both must derive from xyz.
  test.each([
    [`NaN (periodic)`, [NaN, NaN, NaN], true],
    [`NaN (open)`, [NaN, NaN, NaN], false],
    [`missing`, undefined, true],
  ] as const)(
    `falls back to xyz when a site's fractional coords are %s`,
    (_name, abc, periodic) => {
      const cube = 25.8
      // oxfmt-ignore
      const good = make_crystal(cube, [[`Au`, [0.45, 0.45, 0.45]], [`Au`, [0.55, 0.45, 0.45]], [`Au`, [0.45, 0.55, 0.45]], [`Au`, [0.45, 0.45, 0.55]]])
      good.lattice.pbc = [periodic, periodic, periodic]
      const expected = characteristic_atom_spacing(good)
      const sites = good.sites.map((site, idx) => ({ ...site, label: `Au${idx + 1}`, abc }))
      const damaged = { ...good, sites } as unknown as Crystal
      expect(characteristic_atom_spacing(damaged)).toBeCloseTo(expected, 6)
      if (abc) {
        const encoded = encode_frame({ step: 0, structure: damaged })
        const numeric = new FrameView().update(encoded).structure
        const columns = numeric_sites.get(numeric)
        if (!columns) throw new Error(`Expected numeric sites`)
        const materialize = vi.spyOn(columns, `materialize`)
        const actual = [characteristic_atom_spacing(numeric)]
        const reference = [characteristic_atom_spacing(damaged)]
        expect(max_abs_error(actual, reference)).toBe(0)
        expect(max_rel_error(actual, reference)).toBe(0)
        expect(materialize).not.toHaveBeenCalled()
      }
      // and specifically not the vacuum-blind cell density it exists to replace
      expect(characteristic_atom_spacing(damaged)).toBeLessThan(
        Math.cbrt(good.lattice.volume / good.sites.length) / 2,
      )
    },
  )

  test(`ignores PBC image sites, so toggling them cannot resize arrows`, () => {
    const structure = structures[0]
    const image_site = { ...structure.sites[0], provenance: { image_of: 0 } }
    expect(
      characteristic_atom_spacing({ ...structure, sites: [...structure.sites, image_site] }),
    ).toBe(characteristic_atom_spacing(structure))
  })

  // planar and linear arrangements have a zero-thickness box; the floor keeps them finite
  // oxfmt-ignore
  test.each([
    [`a compact molecule`, [[0, 0, 0], [0.96, 0, 0], [-0.24, 0.93, 0]], 0.7, 1.3],
    [`a flat ring`, [[0, 0, 0], [1.4, 0, 0], [2.1, 1.2, 0], [1.4, 2.4, 0]], 0.5, 2],
    [`a straight chain`, [[0, 0, 0], [1.5, 0, 0], [3, 0, 0]], 0.5, 2],
  ] satisfies [string, Vec3[], number, number][])(
    `falls back to the bounding box for %s`,
    (_name, positions, low, high) => {
      const spacing = characteristic_atom_spacing({
        sites: positions.map((xyz) => create_site(`C`, xyz, xyz, `C`)),
      })
      expect(spacing).toBeGreaterThan(low)
      expect(spacing).toBeLessThan(high)
    },
  )
})
