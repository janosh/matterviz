import type { EosKind, EosParams } from '#lib/eos/index.ts'
import {
  EOS_KINDS,
  eos_energy,
  eos_gradient,
  eos_pressure,
  fit_eos,
  PARAM_KEYS,
} from '#lib/eos/fit.ts'
import { solve_linear_system } from '#lib/math.ts'
import { describe, expect, test } from 'vite-plus/test'

// Two energy–volume scans: a 9-point Birch–Murnaghan curve with ~1 meV pseudo-noise (Cu-like)
// and the ASE equation-of-state tutorial numbers for fcc Ag
const SCANS = {
  cu_like: {
    volumes: [10.384, 10.738, 11.092, 11.446, 11.8, 12.154, 12.508, 12.862, 13.216],
    energies: [
      -3.60480992, -3.65001692, -3.67844077, -3.69497369, -3.70053567, -3.69525616,
      -3.68211321, -3.66370053, -3.64106684,
    ],
  },
  ase_ag: {
    volumes: [13.72, 14.83, 16.0, 17.23, 18.52],
    energies: [-56.29, -56.41, -56.46, -56.46, -56.42],
  },
}
// Smoke check against a recognisable external fit: [E0, V0, B0, B0'] for the ASE Ag scan from
// pymatgen.analysis.eos.EOS(eos_name).fit(volumes, energies) (v2025)
const PYMATGEN_AG_FITS: Record<EosKind, number[]> = {
  birch_murnaghan: [-56.4656624, 16.56664708, 0.4935225782, 4.959313006],
  murnaghan: [-56.4656037, 16.57279411, 0.4896946525, 4.752932545],
  vinet: [-56.46568473, 16.563773, 0.4951905784, 5.053985404],
}
const to_params = ([e0, v0, b0, b0_prime]: number[]): EosParams => ({ e0, v0, b0, b0_prime })
const rel_err = (val: number, ref: number) => Math.abs(val - ref) / Math.abs(ref)
const rmse = (kind: EosKind, params: EosParams, volumes: number[], energies: number[]) =>
  Math.hypot(...volumes.map((vol, idx) => eos_energy(kind, params, vol) - energies[idx])) /
  Math.sqrt(volumes.length)
// 5-point central difference, O(h⁴) truncation
const five_point = (func: (arg: number) => number, arg: number, step: number) =>
  (func(arg - 2 * step) - 8 * func(arg - step) + 8 * func(arg + step) - func(arg + 2 * step)) /
  (12 * step)

const scan_cases = Object.entries(SCANS).flatMap(([name, scan]) =>
  EOS_KINDS.map((kind) => [name, kind, scan] as const),
)

describe(`fit_eos`, () => {
  const truth: EosParams = { e0: -10.5, v0: 40, b0: 0.6, b0_prime: 4.5 }
  test.each(EOS_KINDS)(`%s matches pymatgen on the ASE Ag scan`, (kind) => {
    const { volumes, energies } = SCANS.ase_ag
    const fit = fit_eos(volumes, energies, kind)
    const ref = to_params(PYMATGEN_AG_FITS[kind])
    // scipy's leastsq and our LM stop at slightly different points on a flat 4-parameter
    // surface; measured max relative gaps are 3e-8 for E0/V0 and 2.2e-6 for B0 and B0' (the
    // weakly determined pair)
    for (const [idx, key] of PARAM_KEYS.entries()) {
      expect(rel_err(fit[key], ref[key])).toBeLessThan(idx < 2 ? 1e-7 : 1e-5)
    }
    // the fit is a least-squares optimum: the pymatgen parameters cannot do better
    expect(fit.rmse).toBeLessThanOrEqual(rmse(kind, ref, volumes, energies) * (1 + 1e-9))
  })

  test.each(scan_cases)(
    `%s / %s: Jᵀr = 0 at the optimum and σ² = SSR/(n−p)·(JᵀJ)⁻¹`,
    (_name, kind, { volumes, energies }) => {
      const fit = fit_eos(volumes, energies, kind)
      const residuals = volumes.map((vol, idx) => eos_energy(kind, fit, vol) - energies[idx])
      const sum_sq = residuals.reduce((acc, res) => acc + res ** 2, 0)
      expect(fit.rmse).toBeCloseTo(Math.sqrt(sum_sq / volumes.length), 12)
      const gradients = volumes.map((vol) => eos_gradient(kind, fit, vol))
      const columns = PARAM_KEYS.map((key) => gradients.map((grad) => grad[key]))
      // stationarity: the residual is orthogonal to every Jacobian column. Measured cosines
      // ≤ 7e-9 (Murnaghan, Cu-like); stopping LM after its first step or at a 1e-2 relative step
      // fails this
      for (const column of columns) {
        const dot_jr = column.reduce((acc, val, idx) => acc + val * residuals[idx], 0)
        expect(Math.abs(dot_jr) / (Math.hypot(...column) * Math.sqrt(sum_sq))).toBeLessThan(
          1e-6,
        )
      }
      // covariance from the unscaled normal matrix: measured relative gaps ≤ 9e-15
      const normal = columns.map((col_a) =>
        columns.map((col_b) => col_a.reduce((acc, val, idx) => acc + val * col_b[idx], 0)),
      )
      const variance = sum_sq / (volumes.length - PARAM_KEYS.length)
      for (const [idx, key] of PARAM_KEYS.entries()) {
        const unit = PARAM_KEYS.map((_key, jdx) => (jdx === idx ? 1 : 0))
        const inv_column = solve_linear_system(normal, unit)
        expect(inv_column).not.toBeNull()
        const expected = Math.sqrt(variance * (inv_column?.[idx] ?? NaN))
        expect(rel_err(fit.std_errors?.[key] ?? NaN, expected)).toBeLessThan(1e-12)
      }
      // 1 eV/A^3 = e·1e21 Pa = 160.2176634 GPa (exact since the 2019 SI)
      expect(fit.b0_gpa / fit.b0).toBeCloseTo(160.2176634, 6)
    },
  )

  // 4 parameters through 4 points leave no residual degree of freedom to estimate noise from
  test(`a 4-point scan has no standard errors`, () => {
    const volumes = [36, 38, 42, 44]
    const energies = volumes.map((vol) => eos_energy(`birch_murnaghan`, truth, vol))
    expect(fit_eos(volumes, energies).std_errors).toBeNull()
  })

  // Beyond the typical solid (v0 40 A^3, b0 0.6 eV/A^3): a soft material (b0 1e-3), a tiny
  // and a huge cell (v0 0.04 and 4e7 A^3). Without Marquardt scaling of the normal matrix its
  // diagonal spans 1e10 and the solver's pivot test rejects every step, so the fit silently
  // returned the parabola guess (b0_prime = 4 exactly, b0 off by 11%). Measured worst gap
  // 1.2e-11 (B0' of the soft Vinet case): its ~1e-5 eV cubic term sits on E0 = -10.5 eV, whose
  // 1.8e-15 eV ulp caps how well B0' is determined
  test.each(
    EOS_KINDS.flatMap((kind) =>
      [
        truth,
        { ...truth, b0: 1e-3 },
        { ...truth, v0: 0.04, b0: 600 },
        { ...truth, v0: 4e7, b0: 6e-7 },
      ].map((params) => [kind, params] as const),
    ),
  )(`%s recovers exact parameters from noise-free data %j`, (kind, params) => {
    const volumes = Array.from({ length: 11 }, (_, idx) => params.v0 * (0.85 + 0.03 * idx))
    const energies = volumes.map((vol) => eos_energy(kind, params, vol))
    const fit = fit_eos(volumes, energies, kind)
    for (const key of PARAM_KEYS) expect(rel_err(fit[key], params[key])).toBeLessThan(1e-10)
    expect(fit.rmse).toBeLessThan(1e-9)
  })

  // Expansion-heavy scan (0.95–1.6·V0): anharmonicity pulls the parabola vertex below the
  // smallest volume although V0 is bracketed, so a vertex-in-range guard rejected it. The
  // guess sits far off, so LM takes many steps and its stopping rule shows: measured worst gap
  // 1.7e-15 at the 1e-12 relative step tolerance, 1.4e-10 to 5.3e-9 at 1e-6 and up to 9.7e-12
  // (BM, Vinet) at 1e-8
  test.each(EOS_KINDS)(`%s fits a bracketed but lopsided scan`, (kind) => {
    const volumes = Array.from({ length: 14 }, (_, idx) => 40 * (0.95 + 0.05 * idx))
    const energies = volumes.map((vol) => eos_energy(kind, truth, vol))
    const fit = fit_eos(volumes, energies, kind)
    for (const key of PARAM_KEYS) expect(rel_err(fit[key], truth[key])).toBeLessThan(1e-12)
  })

  // 8 exact points from 1.2·V0 (or 1.3·V0) outward: before the bracket check, Vinet returned
  // V0 off by 27× and Murnaghan by 100% with no error, only a 0.3–2.5 eV RMSE
  test.each(EOS_KINDS.flatMap((kind) => [1.2, 1.3].map((start) => [kind, start] as const)))(
    `%s refuses a scan that does not bracket the minimum (start %s·V0)`,
    (kind, start) => {
      const volumes = Array.from({ length: 8 }, (_, idx) => 40 * (start + 0.04 * idx))
      const energies = volumes.map((vol) => eos_energy(kind, truth, vol))
      expect(() => fit_eos(volumes, energies, kind)).toThrow(/must bracket the energy minimum/)
    },
  )

  // A bracketing scan can still land the fit outside its own volumes once noise enters: this
  // Cu-like 9-point scan at ~20 meV silently returned V0 = 9.82, B0' = 42.7 against a truth of
  // 40 / 4.5. Vinet still lands at V0 = 11.05 and must be rejected, not reported.
  test(`rejects a noisy fit whose V0 escapes the scanned volumes`, () => {
    const volumes = [36, 37, 38, 39, 40, 41, 42, 43, 44]
    const energies = [
      -10.359965146, -10.427177245, -10.466421621, -10.500782148, -10.501370108, -10.501183896,
      -10.463480846, -10.432090326, -10.402130406,
    ]
    expect(() => fit_eos(volumes, energies, `vinet`)).toThrow(
      /must lie inside the scanned range/,
    )
    // the damping-ladder reset recovers Birch-Murnaghan on the same data
    expect(fit_eos(volumes, energies, `birch_murnaghan`).v0).toBeCloseTo(39.84, 1)
  })

  test(`kind defaults to Birch–Murnaghan and unknown kinds throw`, () => {
    const { volumes, energies } = SCANS.ase_ag
    expect(fit_eos(volumes, energies).kind).toBe(`birch_murnaghan`)
    expect(() => fit_eos(volumes, energies, `birch` as EosKind)).toThrow(`Unknown EOS kind`)
  })

  test(`large scans reach minimum validation without overflowing the argument stack`, () => {
    const volumes = Array.from({ length: 150_000 }, (_, idx) => idx + 1)
    expect(() => fit_eos(volumes, volumes)).toThrow(/must bracket the energy minimum/)
  })

  test.each([
    [[1, 2, 3], [1, 2], /3 volumes but 2 energies/],
    [[1, 2, 3], [1, 2, 3], /at least 4 volumes, got 3/],
    [[1, 1, 2, 3], [1, 2, 3, 4], /volumes must be distinct/],
    [[1, 2, 3, 4], [1, 2, Number.NaN, 4], /energies finite, got V=3, E=NaN at index 2/],
    [[Number.NaN, Number.NaN, Number.NaN, 1], [1, 2, 3, 4], /volumes must be finite/], // not "distinct"
    [[-1, 2, 3, 4], [1, 2, 3, 4], /volumes must be finite and positive.*V=-1, E=1 at index 0/],
    [[1, 2, 3, Infinity], [3, 1, 2, 4], /volumes must be finite.*V=Infinity, E=4 at index 3/],
    [[1, 2, 3, 4, 5], [1, 2, 3, 4, 5], /must bracket the energy minimum/], // straight line
    [[1, 2, 3, 4, 5], [0, 3, 4, 3, 0], /must bracket the energy minimum/], // concave-down
    [[2, 1, 3, 4], [0, 0, 0, 1], /no minimum in volume/], // flat around the lowest point
  ])(`rejects bad input %j %j`, (volumes, energies, message) => {
    expect(() => fit_eos(volumes, energies)).toThrow(message)
  })
})

describe(`eos_energy / eos_pressure / eos_gradient`, () => {
  const params: EosParams = { e0: -5, v0: 20, b0: 0.9, b0_prime: 4.3 }
  const central_diff = (func: (arg: number) => number, arg: number, step: number) =>
    (func(arg + step) - func(arg - step)) / (2 * step)

  test.each(EOS_KINDS)(`%s: E(V0) = E0, P(V0) = 0, E is convex around V0`, (kind) => {
    expect(eos_energy(kind, params, params.v0)).toBeCloseTo(params.e0, 12)
    expect(eos_pressure(kind, params, params.v0)).toBeCloseTo(0, 12)
    for (const vol of [16, 18, 22, 25]) {
      expect(eos_energy(kind, params, vol)).toBeGreaterThan(params.e0)
    }
  })

  // O(h²) truncation on smooth curves: observed gaps are ~1e-10 eV/A^3 (pressure) and
  // ≤ 1e-9 (parameter gradient)
  test.each(EOS_KINDS)(
    `%s: pressure, bulk modulus and parameter gradient match central differences`,
    (kind) => {
      const energy_at = (vol: number) => eos_energy(kind, params, vol)
      const pressure_at = (vol: number) => eos_pressure(kind, params, vol)
      expect(-params.v0 * central_diff(pressure_at, params.v0, 1e-5)).toBeCloseTo(params.b0, 7)
      for (const vol of [15, 18, 20, 23, 27]) {
        expect(Math.abs(pressure_at(vol) + central_diff(energy_at, vol, 1e-5))).toBeLessThan(
          1e-8,
        )
        const analytic = eos_gradient(kind, params, vol)
        for (const key of PARAM_KEYS) {
          const energy_with = (val: number) => eos_energy(kind, { ...params, [key]: val }, vol)
          const step = 1e-5 * Math.max(Math.abs(params[key]), 1)
          const numeric = central_diff(energy_with, params[key], step)
          expect(Math.abs(analytic[key] - numeric)).toBeLessThan(1e-7)
        }
      }
    },
  )

  // B = −V dP/dV from the analytic pressure, differentiated with 5-point stencils. B'(V0) =
  // (dB/dV)/(dP/dV) pins the B0' coefficient that self-consistent fits cannot: a BM mutant
  // (B0' − 3.9 for B0' − 4) is off by 0.1, measured stencil noise is ≤ 1.1e-8
  const bulk_modulus = (kind: EosKind, vol: number) =>
    -vol * five_point((arg) => eos_pressure(kind, params, arg), vol, 1e-3)
  test.each(EOS_KINDS)(`%s: B(V0) = B0 and dB/dP at V0 = B0'`, (kind) => {
    const pressure_at = (vol: number) => eos_pressure(kind, params, vol)
    const bulk_at = (vol: number) => bulk_modulus(kind, vol)
    expect(Math.abs(bulk_at(params.v0) - params.b0)).toBeLessThan(1e-9)
    const db_dp =
      five_point(bulk_at, params.v0, 1e-2) / five_point(pressure_at, params.v0, 1e-2)
    expect(Math.abs(db_dp - params.b0_prime)).toBeLessThan(1e-6)
  })

  // Murnaghan's defining assumption B(P) = B0 + B0'·P holds at every volume, not only V0.
  // Measured deviation ≤ 7e-12 eV/A^3 over 0.7–1.5·V0
  test(`murnaghan: B(V) is linear in P`, () => {
    for (const vol of [14, 17, 20, 24, 30]) {
      const pressure = eos_pressure(`murnaghan`, params, vol)
      const deviation =
        bulk_modulus(`murnaghan`, vol) - (params.b0 + params.b0_prime * pressure)
      expect(Math.abs(deviation)).toBeLessThan(1e-9)
    }
  })

  test(`the three forms agree to 2nd order near V0 and differ far from it`, () => {
    const near = EOS_KINDS.map((kind) => eos_energy(kind, params, params.v0 * 1.01))
    const far = EOS_KINDS.map((kind) => eos_energy(kind, params, params.v0 * 1.5))
    expect(Math.max(...near) - Math.min(...near)).toBeLessThan(1e-6)
    expect(Math.max(...far) - Math.min(...far)).toBeGreaterThan(1e-2)
  })
})
