import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { EllipsoidAtoms } from '#lib/structure/ellipsoid-atoms.ts'
import { make_site } from '#lib/structure/site.ts'
import {
  default_tensor_convention,
  scale_site_tensors,
  site_tensor_axes,
  tensor_from_pas,
  tensor_parameters,
} from '#lib/structure/site-tensors.ts'
import {
  quadrupolar_coupling_mhz,
  resolve_isotopes,
  tensor_units,
} from '#lib/structure/tensor-units.ts'
import {
  chi3_cdf,
  ellipsoid_scale,
  symmetric_eigen_3x3,
  thermal_ellipsoid,
} from '#lib/structure/thermal-ellipsoids.ts'
import { Color, InstancedMesh, Raycaster, Vector3 } from 'three/webgpu'
import { describe, expect, test } from 'vite-plus/test'

const max_abs_diff = (mat_a: Matrix3x3, mat_b: Matrix3x3): number =>
  Math.max(...mat_a.flat().map((val, idx) => Math.abs(val - mat_b.flat()[idx])))

describe(`site tensors`, () => {
  const axes_for = (tensor: unknown) =>
    site_tensor_axes([make_site(`O`, [0, 0, 0], [0, 0, 0], `O`, { efg: tensor })], {
      key: `efg`,
      convention: `increasing`,
    })
  // Left-handed frame with the -4 direction along (4,3,0). Matrices below are hand-calculated.
  // oxfmt-ignore
  const rotated = tensor_from_pas([3, -4, 1], [[0, 0.8, -0.6], [0, 0.6, 0.8], [-1, 0, 0]])
  // oxfmt-ignore
  const symmetric: Matrix3x3 = [[-2.2, -2.4, 0], [-2.4, -0.8, 0], [0, 0, 3]]
  test(`reconstructs the signed tensor from unsorted PAS columns`, () => {
    expect(max_abs_diff(rotated, symmetric)).toBeLessThan(4 * Number.EPSILON)
  })

  // oxfmt-ignore
  test.each([
    [`PAS`, rotated],
    [`matrix plus a skew part`, [[-2.2, -1.4, 0], [-3.4, -0.8, 0], [0, 0, 3]]],
  ])(`draws the symmetric part of a %s in the Cartesian frame`, (_label, tensor) => {
    const original = structuredClone(tensor)
    const [shape] = scale_site_tensors(axes_for(tensor), 0.5)
    if (!shape) throw new Error(`Expected tensor ellipsoid`)
    const { values, transform } = shape
    // At most eight f64 eps per unit for one Jacobi rotation and the two products.
    const errors = values.map((val, idx) => Math.abs(val - [-4, 1, 3][idx]))
    expect(Math.max(...errors)).toBeLessThan(32 * Number.EPSILON)
    expect(math.det_3x3(transform)).toBeCloseTo(0.5 ** 3 * 4 * 1 * 3, 12)
    const shape_matrix = math.dot(transform, math.transpose_3x3(transform))
    const expected: Matrix3x3 = [[2.65, 1.8, 0], [1.8, 1.6, 0], [0, 0, 2.25]]
    expect(max_abs_diff(shape_matrix, expected)).toBeLessThan(24 * Number.EPSILON)
    expect(tensor).toStrictEqual(original)
  })

  // oxfmt-ignore
  test.each([
    [[0, 0, 0], undefined],
    [[-2, -2, -2], [1, 1, 1]],
    [[-2, 0, 2], [1, 0.001, 1]],
    [[0, 0, 2], [0.001, 0.001, 1]],
  ] as [Vec3, Vec3 | undefined][])(`handles degenerate values %j`, (values, expected) => {
    const [shape] = scale_site_tensors(axes_for(tensor_from_pas(values, math.IDENTITY_3X3)), 0.5)
    expect(shape?.semi_axes).toStrictEqual(expected)
    if (shape) expect(shape.values).toStrictEqual(values)
  })

  test(`rejects unknown conventions even before a site has tensor data`, () => {
    expect(() => site_tensor_axes([], { key: `` })).toThrow(/non-empty/)
    // @ts-expect-error invalid settings from untyped callers
    expect(() => site_tensor_axes([], { key: `efg`, convention: `invalid` })).toThrow(
      /Unknown tensor convention/,
    )
  })

  // A diagonal input only permutes columns and flips signs, so all checks are exact.
  test.each([
    [`increasing`, [1, 6, 8]],
    [`decreasing`, [8, 6, 1]],
    [`haeberlen`, [8, 6, 1]],
    [`nqr`, [6, 8, 1]],
  ] as const)(`%s keeps PAS columns paired and right handed`, (order, expected) => {
    const shielding = tensor_from_pas([1, 6, 8], math.IDENTITY_3X3)
    const site = make_site(`O`, [0, 0, 0], [0, 0, 0], `O`, { shielding })
    for (const centered of [false, true]) {
      const layer = { key: `shielding`, anisotropy_only: centered, convention: order }
      const [frame] = site_tensor_axes([site], layer)
      if (!frame) throw new Error(`missing tensor`)
      const { values, vectors } = frame
      expect(values).toStrictEqual(expected.map((val) => (centered ? val - 5 : val)))
      expect(math.det_3x3(vectors)).toBe(1)
      const restored = values.map((val) => (centered ? val + 5 : val)) as Vec3
      expect(max_abs_diff(tensor_from_pas(restored, vectors), shielding)).toBe(0)
      expect(tensor_parameters(frame)).toStrictEqual({
        isotropic: 5,
        anisotropy: -6,
        reduced_anisotropy: -4,
        asymmetry: 0.5,
        span: 7,
        skew: -3 / 7,
      })
      expect(Math.max(...(scale_site_tensors([frame])[0]?.semi_axes ?? []))).toBe(0.5)
    }
  })

  test.each([
    [`ms_local`, `haeberlen`, -3 / 7],
    [`magnetic_shielding`, `haeberlen`, -3 / 7],
    [`chemical_shift_valence`, `haeberlen`, 3 / 7],
    [`electric_field_gradient`, `nqr`, 3 / 7],
    [`efg_local`, `nqr`, 3 / 7],
    [`polarizability`, `increasing`, 3 / 7],
  ] as const)(`%s chooses the expected order and skew sign`, (key, order, skew) => {
    expect(default_tensor_convention(key)).toBe(order)
    const site = make_site(`O`, [0, 0, 0], [0, 0, 0], `O`, {
      [key]: tensor_from_pas([1, 6, 8], math.IDENTITY_3X3),
    })
    const [frame] = site_tensor_axes([site], { key })
    if (!frame) throw new Error(`missing tensor`)
    expect(frame.values).toStrictEqual(
      { nqr: [6, 8, 1], haeberlen: [8, 6, 1], increasing: [1, 6, 8] }[order],
    )
    expect(tensor_parameters(frame).skew).toBe(skew)
  })

  test.each([
    [`au`, `V/Å²`, 97.173624424],
    [`V/A^2`, `a.u.`, 1 / 97.173624424],
    [`a.u.`, `a.u.`, 1],
    [`V/Å²`, `V/Å²`, 1],
    [`V/m^2`, `V/Å²`, 1e-20],
    [`V/Å²`, `V/m²`, 1e20],
  ] as const)(`converts EFG from %s to %s`, (unit, efg_unit, expected) => {
    const display = tensor_units({ key: `efg_local`, unit, efg_unit })
    expect(display.unit).toBe(efg_unit)
    // The CODATA reference is rounded to the nearest 1e-9 V/Å².
    expect(Math.abs(display.factor / expected - 1)).toBeLessThan(0.5e-9 / 97)
  })

  test.each([undefined, `arbitrary`, `MHz`])(`never guesses EFG units from %s`, (unit) => {
    expect(tensor_units({ key: `efg`, unit, efg_unit: `a.u.` })).toMatchObject({
      unit,
      factor: 1,
      efg_unit: undefined,
    })
  })

  test(`EFG conversion requires an EFG key and honors an explicit source over file metadata`, () => {
    const structure = { sites: [], properties: { tensor_units: { efg: `au` } } }
    expect(tensor_units({ key: `efg`, unit: `V/A^2` }, structure).unit).toBe(`V/Å²`)
    expect(tensor_units({ key: `hyperfine`, unit: `au`, efg_unit: `V/Å²` })).toMatchObject({
      unit: `a.u.`,
      factor: 1,
      efg_unit: undefined,
    })
  })

  test.each([
    [1, `a.u.`, -6.010399033],
    [-1, `V/Å²`, 0.061852165],
    [-1e20, `V/m²`, 0.061852165],
  ] as const)(`signed 17O coupling for Vzz = %d %s`, (v_zz, unit, expected) => {
    // SI reference values rounded to the nearest 1e-9 MHz.
    expect(Math.abs(quadrupolar_coupling_mhz(v_zz, unit, -25.58) - expected)).toBeLessThan(
      5e-10,
    )
  })

  test.each([
    [16, undefined],
    [0, { O: { 0: 5 } }],
    [17, { O: { 17: NaN } }],
  ] as const)(
    `reports an invalid quadrupole for %iO and keeps valid selections`,
    (mass, moments) => {
      const { selected, warning } = resolve_isotopes({
        isotopes: { H: 2, O: mass },
        quadrupole_moments: moments,
      })
      expect(warning).toBe(`Unknown or invalid quadrupole moment for ${mass}O`)
      expect(selected).toStrictEqual({ H: { name: `2H`, moment: 2.85783 } })
    },
  )

  test(`rejects invalid overrides from untyped settings`, () => {
    expect(
      // @ts-expect-error null must not silently select the preset
      resolve_isotopes({ isotopes: { O: 17 }, quadrupole_moments: { O: { 17: null } } })
        .warning,
    ).toContain(`17O`)
    // @ts-expect-error invalid settings from JavaScript
    expect(() => tensor_units({ key: `efg`, unit: `au`, efg_unit: `ppm` })).toThrow(/EFG unit/)
  })

  test(`a sphere has no defined asymmetry or skew`, () => {
    const [frame] = axes_for(math.IDENTITY_3X3)
    if (!frame) throw new Error(`missing tensor`)
    expect(tensor_parameters(frame)).toMatchObject({
      anisotropy: 0,
      span: 0,
      asymmetry: null,
      skew: null,
    })
  })

  test(`element multipliers and visibility leave shared scale and source tensors intact`, () => {
    const sites = [
      make_site(`O`, [0, 0, 0], [0, 0, 0], `O`, {
        efg: tensor_from_pas([-4, 2, 2], math.IDENTITY_3X3),
      }),
      make_site(`C`, [0, 0, 0], [1, 0, 0], `C`, {
        efg: tensor_from_pas([-2, 1, 1], math.IDENTITY_3X3),
      }),
    ]
    const frames = site_tensor_axes(sites, { key: `efg` })
    const [oxygen, carbon] = scale_site_tensors(frames, undefined, {
      sites,
      scales: { C: 3 },
      hidden: [`O`],
    })
    expect(oxygen).toBeNull()
    expect(carbon?.semi_axes).toStrictEqual([0.375, 0.375, 0.75])
    expect(
      scale_site_tensors(frames, 1, { sites, scales: { C: 2 } })[1]?.semi_axes,
    ).toStrictEqual([2, 2, 4])
    // Normalize shape only. Keep the signs and values for readouts and ignore both scales.
    const normalized = scale_site_tensors(frames, 7, {
      sites,
      normalize_sites: true,
      scales: { C: 3 },
      radius_scale: 2,
    })
    expect(normalized.map((shape) => shape?.semi_axes)).toStrictEqual([
      [0.5, 0.5, 1],
      [0.5, 0.5, 1],
    ])
    expect(normalized.map((shape) => shape?.values)).toStrictEqual([
      [2, 2, -4],
      [1, 1, -2],
    ])
    expect(scale_site_tensors(frames)[0]?.semi_axes).toStrictEqual([0.25, 0.25, 0.5])
    expect(() => scale_site_tensors(frames, 1, { sites, scales: { O: 0 } })).toThrow(/scale/)
  })

  test(`a purely antisymmetric tensor has no ellipsoid`, () => {
    // oxfmt-ignore
    const axes = axes_for([[0, -2, 1], [2, 0, 3], [-1, -3, 0]])
    expect(scale_site_tensors(axes, 1)).toStrictEqual([null])
  })

  test(`auto scale preserves signed magnitude ratios across sites and skips absent tensors`, () => {
    const [first, second, missing, zero] = scale_site_tensors([
      ...axes_for(tensor_from_pas([-8, 2, 4], math.IDENTITY_3X3)),
      ...axes_for(tensor_from_pas([-1, 2, 4], math.IDENTITY_3X3)),
      null,
      ...axes_for(tensor_from_pas([0, 0, 0], math.IDENTITY_3X3)),
    ])
    expect(first?.semi_axes).toStrictEqual([0.5, 0.125, 0.25])
    expect(second?.semi_axes).toStrictEqual([0.0625, 0.125, 0.25])
    expect([missing, zero]).toStrictEqual([null, null])
    expect(scale_site_tensors([null])).toStrictEqual([null])
  })

  test(`anisotropy subtracts the mean before scaling and keeps rotated directions`, () => {
    // A trace-free tensor plus a large shielding offset and a skew part.
    // oxfmt-ignore
    const efg = [[1024, 3, 0], [1, 1024, 0], [0, 0, 1024]]
    const [frame] = site_tensor_axes([make_site(`O`, [0, 0, 0], [0, 0, 0], `O`, { efg })], {
      key: `efg`,
      anisotropy_only: true,
      convention: `increasing`,
    })
    if (!frame) throw new Error(`Expected anisotropic tensor`)
    expect(frame.isotropic).toBe(1024)
    // One 45° Jacobi rotation on a matrix with norm 2, two multiplies per entry.
    expect(
      Math.max(...frame.values.map((val, idx) => Math.abs(val - [-2, 0, 2][idx]))),
    ).toBeLessThan(8 * Number.EPSILON)
    expect(frame.vectors[0][0]).toBe(-frame.vectors[1][0])
    expect(efg[0]).toStrictEqual([1024, 3, 0])
  })

  test(`rounded PAS axes preserve zero and weak anisotropy`, () => {
    const rounded = Math.round(Math.SQRT1_2 * 1e6) / 1e6
    // oxfmt-ignore
    const basis: Matrix3x3 = [[rounded, -rounded, 0], [rounded, rounded, 0], [0, 0, 1]]
    const efg = tensor_from_pas([0.1, 0.1, 0.1], basis)
    const site = make_site(`O`, [0, 0, 0], [0, 0, 0], `O`, { efg })
    const frames = site_tensor_axes([site], { key: `efg`, anisotropy_only: true })
    expect(frames[0]?.values).toStrictEqual([0, 0, 0])
    expect(scale_site_tensors(frames)).toStrictEqual([null])
    // Both rounded axes have squared length 1.000000618898. Scaling the common
    // 1000 by that factor would reverse the sign of this much smaller difference.
    const values: Vec3 = [1000, 1000, 1000.0001]
    const [frame] = axes_for(tensor_from_pas(values, basis))
    if (!frame) throw new Error(`missing tensor`)
    expect(frame.values).toStrictEqual(values)
    expect(tensor_parameters(frame).anisotropy).toBe(values[2] - values[0])
  })

  test.each([0, -1, Infinity, NaN, 1e-40, 1e40])(`rejects unusable scale %s`, (scale) => {
    expect(() => scale_site_tensors(axes_for(symmetric), scale)).toThrow(/scale/)
  })

  test(`rejects invalid properties, axes and values`, () => {
    expect(() => axes_for([1, 2, 3])).toThrow(/"efg" at site index 0/)
    expect(() => axes_for([symmetric[0], symmetric[1], [0, 0, Infinity]])).toThrow(/finite/)
    expect(() => tensor_from_pas([NaN, 1, 2], math.IDENTITY_3X3)).toThrow(/finite/)
    expect(() => tensor_from_pas([1, 1, 2], symmetric)).toThrow(/orthonormal/)
  })
})

describe(`thermal ellipsoids`, () => {
  // oxfmt-ignore
  test.each([
    [`anisotropic ADP`, [[0.0347, 0.0006, 0.0055], [0.0006, 0.026, 0.0009], [0.0055, 0.0009, 0.0345]]],
    [`diagonal`, [[3, 0, 0], [0, 1, 0], [0, 0, 2]]],
    [`degenerate pair`, [[2, 1, 0], [1, 2, 0], [0, 0, 3]]],
    [`isotropic`, [[0.02, 0, 0], [0, 0.02, 0], [0, 0, 0.02]]],
    [`negative entries`, [[1, -2, 0.5], [-2, -3, 1], [0.5, 1, 4]]],
  ] as [string, Matrix3x3][])(`eigen-decomposes a symmetric %s matrix`, (_name, matrix) => {
    const { values, vectors } = symmetric_eigen_3x3(matrix)
    expect(values).toStrictEqual(values.toSorted((val_a, val_b) => val_a - val_b))
    // a proper rotation (orthonormal, det +1) reconstructing the input to a few f64 eps
    const scale = Math.max(...matrix.flat().map(Math.abs))
    const gram = math.dot(math.transpose_3x3(vectors), vectors)
    expect(max_abs_diff(gram, math.IDENTITY_3X3)).toBeLessThan(1e-14)
    expect(math.det_3x3(vectors)).toBeCloseTo(1, 14)
    const diag = math.IDENTITY_3X3.map((row, idx) => row.map((val) => val * values[idx]))
    const rebuilt = math.dot(math.dot(vectors, diag as Matrix3x3), math.transpose_3x3(vectors))
    expect(max_abs_diff(rebuilt, matrix)).toBeLessThan(1e-14 * scale)
  })

  // references: scipy.stats.chi(3).ppf(p)
  test.each([
    [0.1, 0.7644438332246415],
    [0.3, 1.1931689918177055],
    [0.5, 1.5381722544550522],
    [0.9, 2.5002777108094056],
    [0.99, 3.368214175218727],
  ])(`ellipsoid scale at p = %s matches scipy's chi(3) quantile`, (probability, expected) => {
    // bisection to f64 resolution: within 1e-13 of scipy (|value| < 4, ~100 eps)
    expect(Math.abs(ellipsoid_scale(probability) - expected)).toBeLessThan(1e-13)
    expect(Math.abs(chi3_cdf(expected) - probability)).toBeLessThan(1e-14)
  })

  test.each([0, 1, -0.5, Number.NaN])(`rejects probability %s`, (probability) => {
    expect(() => ellipsoid_scale(probability)).toThrow(
      `Ellipsoid probability must be in (0, 1)`,
    )
  })

  // diagonal U: the principal axes are the Cartesian ones, semi-axes c_p (0.1, 0.2, 0.3) Å
  test(`semi-axes are c_p √λ for the eigenvalues of U`, () => {
    // oxfmt-ignore
    const adp: Matrix3x3 = [[0.01, 0, 0], [0, 0.04, 0], [0, 0, 0.09]]
    const ellipsoid = thermal_ellipsoid(adp, 0.5)
    if (!ellipsoid) throw new Error(`expected an ellipsoid`)
    const { semi_axes, axes, transform } = ellipsoid
    const scale = 1.5381722544550522
    const expected = [0.1, 0.2, 0.3].map((sqrt_eigval) => scale * sqrt_eigval)
    expect(
      Math.max(...semi_axes.map((axis, idx) => Math.abs(axis - expected[idx]))),
    ).toBeLessThan(1e-15)
    expect(axes.map((row) => row.map(Math.abs))).toStrictEqual(math.IDENTITY_3X3)
    // the unit-sphere map's columns are the semi-axis vectors: transform · transform^T = c_p² U
    const outer = math.dot(transform, math.transpose_3x3(transform))
    const scaled_adp = adp.map((row) => row.map((val) => scale ** 2 * val)) as Matrix3x3
    expect(max_abs_diff(outer, scaled_adp)).toBeLessThan(1e-15)
  })

  // a refinement artifact, drawn as a plain sphere by the viewer
  test(`has no ellipsoid for a non-positive-definite tensor`, () => {
    // oxfmt-ignore
    const adp: Matrix3x3 = [[0.01, 0, 0], [0, -0.002, 0], [0, 0, 0.03]]
    expect(thermal_ellipsoid(adp, 0.5)).toBeNull()
  })

  test.each([-0.01, 1.01, Infinity, NaN])(`rejects tensor opacity %s`, (opacity) => {
    expect(() => new EllipsoidAtoms().set_opacity(1, opacity)).toThrow(/tensor opacity/)
  })

  // edit-atoms mode's image atoms go to a ghost group: faded toward gray at half opacity
  test(`EllipsoidAtoms ghost group fades colors and halves opacity`, () => {
    const ellipsoid = math.IDENTITY_3X3.map((row) => math.scale([...row], 0.5)) as Matrix3x3
    const atoms = [{ position: [0, 0, 0] as Vec3, radius: 1, color: `#ff0000`, ellipsoid }]
    const [solid, ghost] = [false, true].map((is_ghost) => new EllipsoidAtoms(is_ghost))
    const [red, faded] = [solid, ghost].map((group) => {
      group.update([], 8)
      expect(group.children).toHaveLength(0)
      group.update(atoms, 8)
      group.set_opacity(0.8, 0.4, false, false)
      const mesh = group.children.find((child) => child instanceof InstancedMesh)
      if (!mesh) throw new Error(`expected an ellipsoid mesh`)
      expect(mesh.material).toMatchObject({ opacity: group === ghost ? 0.4 : 0.8 })
      const rgb = mesh.getColorAt(0, new Color()).toArray()
      group.update([{ ...atoms[0], shell_color: `#008080` }], 8)
      expect(mesh.material).toMatchObject({
        visible: false,
        opacity: group === ghost ? 0.4 : 0.8,
        transparent: true,
      })
      group.set_opacity(0)
      expect(mesh.material).toMatchObject({ visible: false })
      group.set_opacity(1)
      expect(mesh.material).toMatchObject({
        visible: true,
        transparent: true,
        opacity: group === ghost ? 0.5 : 1,
      })
      return rgb
    })
    // instance colors are float32: |error| <= 6e-8 on channels <= 1, under closeTo's 5e-7
    const expected = new Color().fromArray(red).lerp(new Color(0x999999), 0.4).toArray()
    expect(faded).toStrictEqual(expected.map((val) => expect.closeTo(val, 6)))
    // picking follows atoms moved within capacity (no stale cached bounding sphere)
    const raycaster = new Raycaster(new Vector3(10, 0, 10), new Vector3(0, 0, -1))
    expect(raycaster.intersectObject(solid)).toStrictEqual([])
    solid.update([{ ...atoms[0], position: [10, 0, 0], shell_color: `#008080` }], 8)
    expect(raycaster.intersectObject(solid)).toHaveLength(1)
    solid.set_opacity(1, 0)
    expect(raycaster.intersectObject(solid)).toStrictEqual([])
    // Shell opacity has no effect after switching to thermal ellipsoids.
    solid.update([{ ...atoms[0], position: [10, 0, 0] }], 8)
    expect(raycaster.intersectObject(solid).map(({ instanceId }) => instanceId)).toStrictEqual(
      [0],
    )
  })
})
