import { element_core } from '#lib/element/core.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import { compute_msd, fit_einstein_diffusion, fit_msd_curves } from '#lib/msd/compute-msd.ts'
import { compute_msd_async } from '#lib/msd/async-compute.svelte.ts'
import type { Pbc } from '#lib/structure/index.ts'
import { describe, expect, it, vi } from 'vite-plus/test'
import { cubic_matrix } from '../test-fixtures.ts'
import {
  ballistic_frames,
  build_positions,
  direct_origin_sum,
  drift_positions,
  make_rng,
  max_rel_error,
  on_x_axis,
} from './helpers.ts'

const ballistic = (velocity: [number, number, number], n_frames: number) =>
  build_positions(ballistic_frames(velocity, n_frames))

describe(`analytic MSD limits`, () => {
  it.each([
    [`axis-aligned`, [0.25, 0, 0] as [number, number, number], 60],
    [`diagonal`, [0.1, -0.2, 0.35] as [number, number, number], 80],
    [`tiny drift`, [1e-4, 2e-4, -3e-4] as [number, number, number], 50],
  ])(`ballistic atom (%s) gives MSD = (|v| * lag)^2`, (_label, velocity, n_frames) => {
    const speed_sq = velocity[0] ** 2 + velocity[1] ** 2 + velocity[2] ** 2
    const result = compute_msd(ballistic(velocity, n_frames))
    const [total] = result.curves
    const expected = result.lags.map((lag) => speed_sq * lag * lag)

    // An exact quadratic through an FFT of length 2^k: S1 - 2 S2 cancels on the scale of the
    // centred positions' variance, ~n_frames^2 / 12 = 530x the lag-1 MSD at 80 frames, so
    // round-off stays near 1e-13 relative, under this bound.
    expect(max_rel_error(total.msd, expected)).toBeLessThan(1e-12)
  })

  it(`averages every time origin at a lag`, () => {
    // One atom at x = 0, 1, 3 gives exactly two lag-1 origins with squared displacements
    // 1 and 4: mean 2.5
    const result = compute_msd(build_positions([[[0, 0, 0]], [[1, 0, 0]], [[3, 0, 0]]]))
    expect(result.curves[0].n_origins).toStrictEqual([2])
    expect(result.curves[0].msd[0]).toBeCloseTo(2.5, 14)
  })

  it.each([
    [`no lattice`, undefined],
    [`with lattice`, cubic_matrix(5)],
  ])(`stationary atoms give MSD exactly 0 at all lags (%s)`, (_label, lattice) => {
    // oxfmt-ignore
    const stationary = [[1.5, -2.25, 0.75], [4, 4, 4]]
    const frames = Array.from({ length: 30 }, () => stationary)
    const result = compute_msd(build_positions(frames, { lattice }))
    for (const curve of result.curves) {
      expect(curve.msd.every((value) => value === 0)).toBe(true)
    }
  })

  it(`recovers the diffusion coefficient of a seeded random walk`, () => {
    // Uniform steps in [-a, a] per dimension: per-dim variance a^2/3, so
    // MSD(dt) = 3 * (a^2/3) * dt = a^2 * dt and D = slope / 6 = a^2 / 6.
    const [n_atoms, n_frames, step_amplitude] = [400, 600, 0.5]
    const rng = make_rng(20260726)
    const current = Array.from({ length: n_atoms }, () => [0, 0, 0])
    const frames = [current.map((xyz) => [...xyz])]
    for (let frame_idx = 1; frame_idx < n_frames; frame_idx++) {
      for (const xyz of current) {
        for (let axis = 0; axis < 3; axis++) {
          xyz[axis] += (rng() * 2 - 1) * step_amplitude
        }
      }
      frames.push(current.map((xyz) => [...xyz]))
    }

    const result = compute_msd(build_positions(frames))
    const [total] = result.curves
    const expected_d = step_amplitude ** 2 / 6

    // MSD(dt) itself must track the analytic line closely over the fit window
    const [fit] = fit_msd_curves(result)
    expect(fit).not.toBeNull()
    if (!fit) return
    const rel_error = Math.abs(fit.diffusion_coefficient - expected_d) / expected_d
    // Measured error for this seed is 0.66%; 2% leaves room for the sampling noise of
    // overlapping origins without admitting mutations (an origin-loop off-by-one and a
    // lag shift both land near 0.64% and would sail through a 5% bound, so the origin
    // count is asserted separately below).
    expect(rel_error).toBeLessThan(0.02)
    expect(fit.r_squared).toBeGreaterThan(0.99)
    // Every origin from 0 to n_frames - 1 - lag inclusive contributes at lag 1
    expect(total.n_origins[0]).toBe(n_frames - result.lags[0])
  })
})

describe(`FFT origin average`, () => {
  it.each([
    [`near the origin`, 0],
    // S1 - 2 S2 on raw coordinates would cancel ~1e6 Å² terms down to ~0.05 Å² MSDs
    [`1000 Å from the origin`, 1000],
  ])(`matches the direct loop for a mixed random walk %s`, (_label, offset) => {
    const [n_frames, n_atoms] = [97, 7]
    const rng = make_rng(7)
    const elements = Array.from({ length: n_atoms }, (_unused, idx) =>
      idx % 3 ? `O` : `Li`,
    ) as ElementSymbol[]
    const current = Array.from({ length: n_atoms }, () => [offset, offset, offset])
    const frames = Array.from({ length: n_frames }, () => {
      for (const xyz of current) for (let axis = 0; axis < 3; axis++) xyz[axis] += rng() - 0.5
      return current.map((xyz) => [...xyz])
    })
    const stream = build_positions(frames, { elements })
    const result = compute_msd(stream, { max_lag_fraction: 1 })
    // Brute-force <|r(t + lag) - r(t)|^2> summand of one atom and origin
    const { positions } = stream
    const squared_disp = (from: number, to: number): number => {
      let sum = 0
      for (let axis = 0; axis < 3; axis++) {
        const delta = positions[to + axis] - positions[from + axis]
        sum += delta * delta
      }
      return sum
    }
    let [max_abs, max_rel] = [0, 0]
    for (const curve of result.curves) {
      const atoms = [...elements.keys()].filter(
        (atom_idx) => curve.label === `Total` || elements[atom_idx] === curve.label,
      )
      for (const [lag_idx, lag] of result.lags.entries()) {
        const expected =
          direct_origin_sum(n_frames, n_atoms, lag, atoms, squared_disp) /
          ((n_frames - lag) * atoms.length)
        const diff = Math.abs(curve.msd[lag_idx] - expected)
        max_abs = Math.max(max_abs, diff)
        max_rel = Math.max(max_rel, diff / expected)
      }
    }
    // Centred coordinates keep the cancellation on the scale of the walk (~10 Å²), so
    // round-off is ~1e-14 relative at the smallest (~0.2 Å²) MSD wherever the walk sits
    expect(max_rel).toBeLessThan(1e-11)
    expect(max_abs).toBeLessThan(1e-11)
  })
})

describe(`periodic unwrapping`, () => {
  // An atom drifting steadily through many periodic images: unwrapped it is ballistic,
  // wrapped it sawtooths. This is the regression guard for the whole feature.
  const [box_length, drift, n_frames] = [2, 0.37, 60]
  const wrapped_frames = Array.from({ length: n_frames }, (_unused, frame_idx) => {
    const raw = drift * frame_idx
    return [[raw - box_length * Math.floor(raw / box_length), 0.5, 0.5]]
  })
  const box = cubic_matrix(box_length)

  it(`turns a drift through many images into a linear MSD`, () => {
    const crossings = Math.floor((drift * (n_frames - 1)) / box_length)
    expect(crossings).toBeGreaterThan(8) // the atom really does leave the box repeatedly

    const result = compute_msd(build_positions(wrapped_frames, { lattice: box }))
    expect(result.unwrapped).toBe(true)
    const expected = result.lags.map((lag) => (drift * lag) ** 2)
    expect(max_rel_error(result.curves[0].msd, expected)).toBeLessThan(1e-12)
  })

  it(`sawtooths without unwrapping (flagged or lattice-free), bounded by the box`, () => {
    // Flagging the coordinates as already unwrapped is the one way to skip the unwrap
    const result = compute_msd(
      build_positions(wrapped_frames, { lattice: box, coords_unwrapped: true }),
    )
    expect(result.unwrapped).toBe(false)
    // Wrapped displacements can never exceed the box diagonal, so the long-lag MSD
    // is capped instead of growing quadratically as the unwrapped answer does.
    const max_wrapped = Math.max(...result.curves[0].msd)
    expect(max_wrapped).toBeLessThan(box_length ** 2)
    expect((drift * result.lags[result.lags.length - 1]) ** 2).toBeGreaterThan(50)
    // frames without a lattice are never unwrapped either
    expect(compute_msd(build_positions(wrapped_frames)).unwrapped).toBe(false)
  })

  // The unwrap decision is global, but the per-frame step used to fall back to a plain
  // coordinate difference wherever that frame's lattice was null. Its neighbours are still
  // wrapped, so that difference is a jump of up to one box length, and since the unwrap
  // accumulates, one null cell poisoned every later frame (445 Å² at lag 10 against a true
  // 900 Å²). The null cell must land on a frame where the atom crossed a face: elsewhere the
  // raw difference coincides with the minimum image and hides the bug.
  const crossing_frame = wrapped_frames.findIndex(
    (frame, frame_idx) =>
      frame_idx > 0 &&
      Math.abs(frame[0][0] - wrapped_frames[frame_idx - 1][0][0]) > box_length / 2,
  )
  // Offsetting the drift puts the first crossing between frames 0 and 1: the unwrap loop
  // starts at frame 1, so a null cell there must fall back to the frame-0 seed
  const shifted = Array.from({ length: n_frames }, (_unused, frame_idx) => {
    const raw = box_length - drift / 2 + drift * frame_idx
    return [[raw - box_length * Math.floor(raw / box_length), 0.5, 0.5]]
  })
  it.each([
    [`a face-crossing frame`, wrapped_frames, crossing_frame],
    [`frame 1, seeded from the frame-0 cell`, shifted, 1],
  ])(`a null lattice at %s does not corrupt the unwrap`, (_label, frames, null_idx) => {
    expect(null_idx).toBeGreaterThan(0)
    expect(frames[null_idx][0][0]).toBeLessThan(frames[null_idx - 1][0][0]) // wrapped here
    const reference = compute_msd(build_positions(frames, { lattice: box }))
    const with_gap = build_positions(frames, { lattice: box })
    if (!with_gap.lattice_matrices) throw new Error(`expected per-frame lattices`)
    with_gap.lattice_matrices[null_idx] = null
    const gapped = compute_msd(with_gap)
    expect(gapped.unwrapped).toBe(true)
    expect(max_rel_error(gapped.curves[0].msd, reference.curves[0].msd)).toBeLessThan(1e-12)
  })

  // A slab is periodic in x/y and open along z. Folding the free axis into the 10 A cell
  // turns a real +6 A hop into -4 A, reporting 16 A² where the answer is 36 A².
  const slab_frames = [[[0, 0, 0]], [[0, 0, 6]]]
  const slab_pbc = [true, true, false] as Pbc

  it.each([
    [`pbc from the collected stream`, { pbc: slab_pbc }, 36],
    [`fully periodic cell`, {}, 16],
  ])(`honours %s`, (_label, input_options, expected) => {
    const result = compute_msd(
      build_positions(slab_frames, { lattice: cubic_matrix(10), ...input_options }),
    )
    expect(result.unwrapped).toBe(true)
    expect(result.curves[0].msd[0]).toBeCloseTo(expected, 10)
  })

  // Steps longer than half the box: minimum image folds them back, so applying it to
  // coordinates LAMMPS already unwrapped (xu/yu/zu) silently destroys the answer.
  const long_step = 1.5
  const long_step_frames = ballistic_frames([long_step, 0, 0], 30)
  const stepped = (coords_unwrapped: boolean) =>
    compute_msd(build_positions(long_step_frames, { lattice: box, coords_unwrapped }))

  it.each([
    [`flagged unwrapped`, true, long_step],
    [`not flagged`, false, long_step - box_length], // min image folds 1.5 -> -0.5
  ])(`honours coords_unwrapped (%s)`, (_label, coords_unwrapped, effective_step) => {
    const result = stepped(coords_unwrapped)
    expect(result.unwrapped).toBe(!coords_unwrapped)
    const expected = result.lags.map((lag) => (effective_step * lag) ** 2)
    expect(max_rel_error(result.curves[0].msd, expected)).toBeLessThan(1e-12)
  })
})

describe(`time-origin averaging`, () => {
  it(`origin counts fall off as n_frames - lag`, () => {
    const n_frames = 41
    const result = compute_msd(ballistic([0.1, 0, 0], n_frames))
    const [total] = result.curves
    expect(result.lags[0]).toBe(1)
    expect(result.lags[result.lags.length - 1]).toBe(Math.floor((n_frames - 1) * 0.5))
    expect(total.n_origins).toStrictEqual(result.lags.map((lag) => n_frames - lag))
    // a single species emits only the total curve
    expect(result.curves.map((curve) => curve.label)).toStrictEqual([`Total`])
    // strictly decreasing
    for (let idx = 1; idx < total.n_origins.length; idx++) {
      expect(total.n_origins[idx]).toBeLessThan(total.n_origins[idx - 1])
    }
  })

  it.each([0.25, 0.5, 1])(`max_lag_fraction %s caps the longest lag`, (fraction) => {
    const n_frames = 101
    const result = compute_msd(ballistic([0.1, 0, 0], n_frames), {
      max_lag_fraction: fraction,
    })
    expect(result.lags[result.lags.length - 1]).toBe(Math.floor((n_frames - 1) * fraction))
  })

  it(`caps the evaluated lags at max_lags by widening the lag spacing`, () => {
    // 400 frames give 199 candidate lags; max_lags 50 thins them to every 4th
    const full = compute_msd(ballistic([0.2, 0, 0], 400))
    const thinned = compute_msd(ballistic([0.2, 0, 0], 400), { max_lags: 50 })
    expect(full.lag_stride).toBe(1)
    expect(thinned.lag_stride).toBe(4)
    expect(thinned.lags).toStrictEqual(full.lags.filter((lag) => lag % 4 === 0))
    // Ballistic MSD is exact at every lag, so thinning only drops points
    const expected = thinned.lags.map((lag) => (0.2 * lag) ** 2)
    expect(max_rel_error(thinned.curves[0].msd, expected)).toBeLessThan(1e-12)
  })
})

describe(`per-element decomposition`, () => {
  it(`separates species and weights the total by atom count`, () => {
    const [fast, slow] = [0.4, 0.1]
    const frames = Array.from({ length: 40 }, (_unused, frame_idx) => [
      [fast * frame_idx, 0, 0],
      [slow * frame_idx, 0, 0],
      [slow * frame_idx, 0, 0],
    ])
    const elements = [`Li`, `O`, `O`] as ElementSymbol[]
    const result = compute_msd(build_positions(frames, { elements }))

    expect(result.curves.map((curve) => curve.label)).toStrictEqual([`Total`, `Li`, `O`])
    const by_label = Object.fromEntries(result.curves.map((curve) => [curve.label, curve]))
    expect(by_label.Li.n_atoms).toBe(1)
    expect(by_label.O.n_atoms).toBe(2)

    const lag = result.lags[3]
    const li_expected = (fast * lag) ** 2
    const o_expected = (slow * lag) ** 2
    expect(by_label.Li.msd[3]).toBeCloseTo(li_expected, 12)
    expect(by_label.O.msd[3]).toBeCloseTo(o_expected, 12)
    // Total is the atom-count weighted mean of the element curves
    expect(by_label.Total.msd[3]).toBeCloseTo((li_expected + 2 * o_expected) / 3, 12)
    // Each curve owns its origin counts; sharing one array lets a caller corrupt the rest
    expect(by_label.Li.n_origins).not.toBe(by_label.Total.n_origins)
    expect(by_label.Li.n_origins).toStrictEqual(by_label.Total.n_origins)
  })
})

describe(`centre-of-mass drift removal`, () => {
  it(`uses the current atomic masses when streams share coordinates`, () => {
    const stream = build_positions([on_x_axis(0, 0), on_x_axis(0, 2)])
    const options = { remove_com_drift: true }
    expect(compute_msd(stream, options).curves[0].msd).toStrictEqual([1])
    stream.elements[1] = `Au`
    const reference = compute_msd({ ...stream, positions: stream.positions.slice() }, options)
    expect(reference.curves[0].msd[0]).toBeGreaterThan(1.9)
    expect(compute_msd(stream, options).curves).toStrictEqual(reference.curves)
  })

  const elements = [`Li`, `O`, `O`, `Si`] as ElementSymbol[]
  const rng = make_rng(7)
  const sites = elements.map(() => [rng(), rng(), rng()].map((value) => 4 * value))
  const mass_of = (symbol: ElementSymbol) => element_core.get(symbol)?.atomic_mass ?? NaN
  // Li and Si recoil along x in inverse proportion to their masses, so the centre of mass rests
  // while the geometric centre drifts (an unweighted centre would change Li's MSD by 27%). On
  // top, the whole system accelerates, ending 37 A from where it started
  const steps = [mass_of(`Si`), 0, 0, -mass_of(`Li`)]
  const recoil = (acceleration: number) =>
    Array.from({ length: 80 }, (_unused, frame_idx) =>
      sites.map(([x_coord, ...rest], atom_idx) =>
        [x_coord + 0.01 * steps[atom_idx] * frame_idx, ...rest].map(
          (value, axis) => value + acceleration * [0.2, -0.05, 0.11][axis] * frame_idx ** 2,
        ),
      ),
    )

  it.each([
    [`free`, null],
    [`wrapped periodic`, cubic_matrix(5)], // the drift carries every atom through the box
  ])(`removes the mass-weighted drift of a %s system`, (_label, lattice) => {
    const wrap = (value: number) => (lattice ? ((value % 5) + 5) % 5 : value)
    const frames = recoil(0.03).map((frame) => frame.map((xyz) => xyz.map(wrap)))
    const drifting = build_positions(frames, { elements, lattice })
    const reference = compute_msd(build_positions(recoil(0), { elements })) // nothing to remove
    const kept = compute_msd(drifting)
    const removed = compute_msd(drifting, { remove_com_drift: true })
    expect([kept.com_drift_removed, removed.com_drift_removed]).toStrictEqual([false, true])
    expect(removed.curves.map(({ label }) => label)).toStrictEqual([`Total`, `Li`, `O`, `Si`])
    // O stays put: off by default its curve is the drift (0.41 A^2 at lag 1), removed it is the
    // round-off of ~40 A coordinates, ulp(40)^2 = 5e-29 A^2 (measured 1.4e-29)
    expect(kept.curves[2].msd[0]).toBeGreaterThan(0.4)
    expect(Math.max(...removed.curves[2].msd)).toBeLessThan(1e-27)
    const errors = [0, 1, 3].map((curve_idx) =>
      max_rel_error(removed.curves[curve_idx].msd, reference.curves[curve_idx].msd),
    )
    // ulp(40 A) = 7e-15 A over Si's 0.07 A steps: ~1e-13 per displacement (measured 4.5e-13)
    expect(Math.max(...errors)).toBeLessThan(1e-11)
    // an options edit reuses the stream's drift-free coordinates, where an equal new stream
    // looks every atom's mass up again
    const mass_lookups = vi.spyOn(element_core, `get`)
    compute_msd(drifting, { remove_com_drift: true, max_lags: 2 })
    const n_cached = mass_lookups.mock.calls.length
    compute_msd(build_positions(frames, { elements, lattice }), { remove_com_drift: true })
    expect(mass_lookups.mock.calls.length - n_cached).toBe(n_cached + elements.length)
  })
})

describe(`Einstein fit`, () => {
  it(`R2 drops with scatter`, () => {
    const range = { start_fraction: 0, end_fraction: 1 }
    const fit = fit_einstein_diffusion([1, 2, 3, 4], [1, 2, 3, 4], [1, 3, 2, 4], range)
    expect(fit?.r_squared).toBeCloseTo(0.64, 14)
  })

  it(`recovers slope, intercept, R2 and D from an exact line`, () => {
    const expected_d = 0.0125
    const lags = Array.from({ length: 50 }, (_unused, idx) => idx + 1)
    const msd = lags.map((time) => 6 * expected_d * time + 0.3)
    const fit = fit_einstein_diffusion(lags, lags, msd)
    expect(fit).not.toBeNull()
    if (!fit) return
    expect(fit.diffusion_coefficient).toBeCloseTo(expected_d, 14)
    expect(fit.slope).toBeCloseTo(6 * expected_d, 14)
    expect(fit.intercept).toBeCloseTo(0.3, 12)
    expect(fit.r_squared).toBeCloseTo(1, 14)
    expect(fit.units).toBe(`Å²/frame`)
    // frames have no length in seconds, so no cm²/s
    expect(fit.diffusion_coefficient_cm2_s).toBeNull()
  })

  it.each([
    [`fs`, 1e-1],
    [`ps`, 1e-4],
    [`ns`, 1e-7],
    [`steps`, null],
  ])(`converts D in Å²/%s to cm²/s`, (time_unit, factor) => {
    const lags = Array.from({ length: 20 }, (_unused, idx) => idx + 1)
    const fit = fit_einstein_diffusion(
      lags,
      lags,
      lags.map((lag) => 6 * lag),
      { time_unit },
    )
    expect(fit?.diffusion_coefficient).toBeCloseTo(1, 12)
    if (factor === null) expect(fit?.diffusion_coefficient_cm2_s).toBeNull()
    else expect(fit?.diffusion_coefficient_cm2_s).toBeCloseTo(factor, 15)
  })

  it.each([
    [1, 2],
    [2, 4],
    [3, 6],
  ])(`divides the slope by 2 * dimensionality (%s D)`, (dimensionality, divisor) => {
    const lags = Array.from({ length: 20 }, (_unused, idx) => idx + 1)
    const fit = fit_einstein_diffusion(
      lags,
      lags,
      lags.map((lag) => 3 * lag),
      { dimensionality },
    )
    expect(fit?.diffusion_coefficient).toBeCloseTo(3 / divisor, 14)
  })

  it(`returns null rather than widening a window with too few points`, () => {
    const lags = [1, 2, 3]
    const options = { start_fraction: 0.9, end_fraction: 0.95 }
    expect(fit_einstein_diffusion(lags, lags, lags, options)).toBeNull()
  })

  // oxfmt-ignore
  it.each([
    [`inverted window`, { start_fraction: 0.8, end_fraction: 0.2 }, /start_fraction .* must be below end_fraction/],
    [`bad dimensionality`, { dimensionality: 0 }, /dimensionality must be positive/],
  ])(`throws on %s`, (_label, options, pattern) => {
    expect(() => fit_einstein_diffusion([1, 2], [1, 2], [1, 2], options)).toThrow(pattern)
  })

  it(`respects a user-adjusted fit window`, () => {
    // Ballistic (quadratic) MSD: a late window has a steeper local slope than an early one
    const result = compute_msd(ballistic([0.3, 0, 0], 200))
    const [early_fit] = fit_msd_curves(result, { start_fraction: 0.05, end_fraction: 0.25 })
    const [late_fit] = fit_msd_curves(result, { start_fraction: 0.7, end_fraction: 1 })
    expect(early_fit).not.toBeNull()
    expect(late_fit).not.toBeNull()
    if (!early_fit || !late_fit) return
    expect(late_fit.slope).toBeGreaterThan(early_fit.slope * 3)
    expect(early_fit.lag_window[1]).toBeLessThan(late_fit.lag_window[0])
  })
})

describe(`time axis`, () => {
  it.each([
    [`no dt is supplied`, {}, 1, `frame`, `Lag (frames)`],
    [`dt and a unit are supplied`, { dt: 0.5, time_unit: `ps` }, 0.5, `ps`, `Lag time (ps)`],
  ])(
    `labels the time axis and D units when %s`,
    (_label, options, delta_time, unit, x_label) => {
      const result = compute_msd(ballistic([0.1, 0, 0], 20), options)
      expect(result.dt).toBe(delta_time)
      expect(result.time_unit).toBe(unit)
      expect(result.x_label).toBe(x_label)
      expect(result.times).toStrictEqual(result.lags.map((lag) => lag * delta_time))
      expect(fit_msd_curves(result)[0]?.units).toBe(`Å²/${unit}`)
    },
  )
})

describe(`input validation`, () => {
  const drifting = (n_frames: number) => ballistic([0.1, 0, 0], n_frames)

  // oxfmt-ignore
  it.each([
    [`single frame`, () => compute_msd(build_positions([[[0, 0, 0]]])), /at least 2 frames/],
    [`element/atom mismatch`, () => compute_msd({ ...drifting(5), elements: [`H`, `H`] as ElementSymbol[] }),
      /element labels for 1 atoms/],
    [`truncated position buffer`, () => compute_msd({ ...drifting(5), positions: new Float64Array(6) }),
      /positions has 6 entries/],
    [`lattice count mismatch`, () => compute_msd({ ...drifting(5), lattice_matrices: [cubic_matrix(3)] }),
      /1 lattice matrices for 5 frames/],
    [`out-of-range max_lag_fraction`, () => compute_msd(drifting(5), { max_lag_fraction: 2 }),
      /max_lag_fraction must be in/],
    // A fractional cap would make the derived lag stride non-integer and index the flat
    // buffer at non-integer frame offsets
    [`fractional max_lags`, () => compute_msd(drifting(20), { max_lags: 1.5 }), /max_lags must be a positive integer/],
    // the full dt/time_unit contract (resolve_lag_time_unit) is tested in trajectory/positions
    [`dt without a time unit`, () => compute_msd(drifting(20), { dt: 0.5 }), /dt was supplied .* without time_unit/],
    [`infinite timestep`, () => compute_msd(drifting(20), { dt: Infinity, time_unit: `ps` }), /dt must be/],
    [`drift removal without a standard atomic mass`, () => compute_msd({ ...drift_positions(5), elements: [`H`, `Xx`] as ElementSymbol[] }, { remove_com_drift: true }),
      /remove_com_drift: no mass for atom 1 \(Xx\)/],
  ])(`throws on %s`, (_label, run, pattern) => {
    expect(run).toThrow(pattern)
  })
})

// happy-dom has no Worker, so this exercises the SSR/no-Worker synchronous fallback;
// worker-path.test.svelte.ts stubs a Worker in to cover the postMessage branch and
// svelte-widgets' worker-client tests the shared dedupe/abort/error rules.
it(`compute_msd_async matches the synchronous result without a Worker`, async () => {
  expect(typeof Worker).toBe(`undefined`)
  const positions = drift_positions(40)
  const async_result = await compute_msd_async(positions)
  expect(async_result).toStrictEqual(compute_msd(positions))
})
