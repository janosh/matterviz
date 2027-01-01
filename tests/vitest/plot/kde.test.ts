import {
  gaussian_kde,
  scott_bandwidth,
  silverman_bandwidth,
  VIOLIN_KDE_OPTS,
} from '#lib/plot/box/kde.ts'
import { describe, expect, test } from 'vite-plus/test'
import { max_abs_error } from '../numeric-helpers.ts'

// Independent O(n*m) Gaussian-sum reference (no subsampling), used to verify gaussian_kde
const ref_density = (samples: number[], grid: number[], bandwidth: number): number[] => {
  const norm = 1 / (samples.length * bandwidth * Math.sqrt(2 * Math.PI))
  return grid.map(
    (g_val) =>
      samples.reduce((sum, sample) => {
        const std_dist = (g_val - sample) / bandwidth
        return sum + Math.exp(-0.5 * std_dist * std_dist)
      }, 0) * norm,
  )
}

// Trapezoidal integral over an ascending grid
const trapz = (grid: number[], density: number[]): number => {
  let area = 0
  for (let idx = 1; idx < grid.length; idx++) {
    area += ((grid[idx] - grid[idx - 1]) * (density[idx] + density[idx - 1])) / 2
  }
  return area
}

const np_rng = (seed: number) => {
  let state = seed
  return () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
}
const normal_samples = (count: number, seed = 1): number[] => {
  const rand = np_rng(seed)
  return Array.from({ length: count }, () => {
    const uniform_1 = Math.max(rand(), 1e-12)
    return Math.sqrt(-2 * Math.log(uniform_1)) * Math.cos(2 * Math.PI * rand())
  })
}

// Three ordered divisions replace a multiplied denominator; allow four f64 epsilons.
const expect_density_close = (actual: number[], reference: number[]) => {
  expect(actual).toHaveLength(reference.length)
  for (const [idx, value] of actual.entries()) {
    expect(Math.abs(value - reference[idx])).toBeLessThanOrEqual(
      4 * Number.EPSILON * Math.abs(reference[idx]) + 2 * Number.MIN_VALUE,
    )
  }
}

describe(`gaussian_kde`, () => {
  test.each([
    { samples: [1, 2, 3, 4, 5], n_points: 17, cut: 2 },
    { samples: [0, 0, 1, 2, 2, 3, 5, 8], n_points: 23, cut: 3 },
    { samples: normal_samples(120, 7), n_points: 64, cut: 2 },
    { samples: [5, 5, 5, 5], n_points: 11, cut: 0 },
    { samples: [3, 1, 2, NaN, 5], n_points: 100, cut: 2 },
  ])(`exact Gaussian sum on $n_points points`, ({ samples, ...opts }) => {
    const { grid, density, bandwidth } = gaussian_kde(Object.freeze(samples), opts)
    const { n_points, cut } = opts
    expect(grid).toHaveLength(n_points)
    expect(bandwidth).toBeGreaterThan(0)
    const finite = samples.filter(Number.isFinite)
    expect(grid[0]).toBe(Math.min(...finite) - cut * bandwidth)
    expect(grid.at(-1)).toBe(Math.max(...finite) + cut * bandwidth)
    if (cut === 0) expect(grid).toStrictEqual(Array(n_points).fill(5))
    expect_density_close(density, ref_density(finite, grid, bandwidth))
  })

  test(`density integrates to ~1 over a wide grid`, () => {
    const { grid, density } = gaussian_kde(normal_samples(500, 3), { n_points: 400, cut: 4 })
    // At least four standard deviations on both sides of every kernel leave < 0.000064 outside.
    expect(Math.abs(trapz(grid, density) - 1)).toBeLessThan(1e-4)
  })

  // Sample variance 2.5, IQR 2. Silverman uses IQR/1.34 since it's smaller than the std.
  test.each([
    [`silverman`, silverman_bandwidth, 0.9 * (2 / 1.34) * 5 ** -0.2],
    [`scott`, scott_bandwidth, Math.sqrt(2.5) * 5 ** -0.2],
  ] as const)(
    `%s bandwidth matches its closed form for [1,2,3,4,5]`,
    (_rule, bandwidth_fn, expected) => {
      expect(bandwidth_fn([1, 2, 3, 4, 5])).toBe(expected)
      // no samples has no bandwidth (n^(-1/5) would return Infinity)
      expect(() => bandwidth_fn([])).toThrow(`KDE bandwidth needs at least one sample`)
    },
  )

  // No variance: the spread falls back to the value's magnitude (R bw.nrd0), then 1 at zero
  // oxfmt-ignore
  test.each([
    [`constant tiny samples`, [1e-6, 1e-6, 1e-6], 1e-6 * 3 ** -0.2],
    [`single sample`, [-5], 5],
    [`constant zeros`, [0, 0], 2 ** -0.2],
  ])(`%s get a kernel at their own scale`, (_desc, samples, spread) => {
    expect(silverman_bandwidth(samples)).toBeCloseTo(0.9 * spread, 15)
    expect(scott_bandwidth(samples)).toBeCloseTo(spread, 15)
    // the default cut=2 grid then stays at the samples' scale too
    const { grid } = gaussian_kde(samples, { n_points: 5 })
    expect((grid.at(-1) ?? NaN) - grid[0]).toBeCloseTo(4 * 0.9 * spread, 12)
  })

  // A far outlier stretches a fixed 100-point grid to ~5 units per step against a 0.2
  // bandwidth. 3 points per bandwidth (capped at 2000) read the bulk's peak within 1%; the
  // worst case, a peak midway between grid points, reads at exp(-1/72) ~ 98.6% of its height.
  // 200.5 sits midway on a step-1/3 grid, and two samples make it outrank the range ends.
  test(`violin grid refines per bandwidth to resolve peaks`, () => {
    const samples = [...normal_samples(1000, 5), 500]
    const coarse = gaussian_kde(samples, {
      ...VIOLIN_KDE_OPTS,
      points_per_bandwidth: undefined,
    })
    const fine = gaussian_kde(samples, VIOLIN_KDE_OPTS)
    const peak = ({ density }: { density: number[] }) => Math.max(...density)
    const fine_axis = Array.from({ length: 2001 }, (_, idx) => -1 + idx / 1000)
    const true_peak = Math.max(...ref_density(samples, fine_axis, fine.bandwidth))
    expect(coarse.grid).toHaveLength(100)
    expect(peak(coarse) / true_peak).toBeLessThan(0.1)
    expect(fine.grid).toHaveLength(2000) // capped by MAX_GRID_POINTS
    expect(peak(fine) / true_peak).toBeGreaterThan(0.99)
    expect([fine.grid[0], fine.grid.at(-1)]).toStrictEqual([
      coarse.grid[0],
      coarse.grid.at(-1),
    ])
    const between = [0, 200.5, 200.5, 400]
    const kde = gaussian_kde(between, { ...VIOLIN_KDE_OPTS, bandwidth: 1 })
    expect(kde.grid).toHaveLength(400 * 3 + 1)
    // the bound holds with equality here, so allow a few ulps of grid round-off
    const [between_peak] = ref_density(between, [200.5], 1)
    expect(peak(kde) / between_peak).toBeGreaterThan(Math.exp(-1 / 72) - 1e-12)
  })

  test(`respects clip bounds (RMSD >= 0)`, () => {
    const clipped = gaussian_kde([0.1, 0.5, 1, 2], { clip: [0, null], n_points: 50 })
    const { grid, bandwidth } = clipped
    expect(grid[0]).toBe(0)
    expect(grid.at(-1)).toBe(2 + 2 * bandwidth)
  })

  test.each<{ label: string; clip: [number | null, number | null] }>([
    { label: `inverted clip`, clip: [10, 5] },
    { label: `clip lower bound above all data`, clip: [100, null] },
    { label: `clip upper bound below all data`, clip: [null, -100] },
  ])(`degrades to empty density on an unusable clip range ($label)`, ({ clip }) => {
    const { grid, density } = gaussian_kde([1, 2, 3, 4, 5], { clip, n_points: 50 })
    expect(grid).toStrictEqual([])
    expect(density).toStrictEqual([])
  })

  // Bandwidth and grid use the full data even when density evaluation is subsampled.
  test.each([
    [`strided subsample`, 4000, 11, 50, 500, 0.05],
    [`binned large-sample path`, 6000, 13, 80, 5000, 0.02],
  ] as const)(
    `%s stays close to the exact KDE`,
    (_label, count, seed, n_points, max_samples, tol) => {
      const samples = normal_samples(count, seed)
      const exact = gaussian_kde(samples, { n_points, cut: 2 })
      const approx = gaussian_kde(samples, { n_points, cut: 2, max_samples })
      // bandwidth comes from the full sample, grid range from full extremes -> identical
      expect(approx.bandwidth).toBe(exact.bandwidth)
      expect(approx.grid).toStrictEqual(exact.grid)
      expect(approx.density).toHaveLength(n_points)
      expect(max_abs_error(approx.density, exact.density)).toBeLessThan(tol)
    },
  )

  // Flattened vectors repeat x, y, z, so a stride in input order can skip a component entirely
  test.each([2, 3])(`subsampling keeps every one of %i interleaved groups`, (n_groups) => {
    const noise = normal_samples(6000, 5)
    const samples = noise.map((val, idx) => 10 * (idx % n_groups) + val)
    const opts = { n_points: 200, bandwidth: 0.3 }
    const exact = gaussian_kde(samples, opts)
    const approx = gaussian_kde(samples, { ...opts, max_samples: 6000 / n_groups })
    expect(max_abs_error(approx.density, exact.density)).toBeLessThan(0.01)
  })

  // A long outlier tail over a narrow bulk is too spread out to bin, so density sums each grid
  // point's kernels within 6 bandwidths only: skipped ones are below exp(-18) of their peak
  test(`outlier tail too wide to bin matches the exact KDE within the 6-sigma cutoff`, () => {
    const samples = [
      ...normal_samples(3000, 3),
      ...Array.from({ length: 30 }, (_, idx) => 10 + 33 * idx),
    ]
    const kde = gaussian_kde(samples, { ...VIOLIN_KDE_OPTS, max_samples: samples.length })
    expect(kde.grid).toHaveLength(2000)
    const reference = ref_density(samples, kde.grid, kde.bandwidth)
    const peak = Math.max(...reference)
    for (const [idx, value] of kde.density.entries()) {
      expect(Math.abs(value - reference[idx])).toBeLessThanOrEqual(
        Math.exp(-18) * peak + 4 * Number.EPSILON * reference[idx],
      )
    }
  })

  test.each([{ samples: [] }, { samples: [NaN, Infinity, -Infinity] }])(
    `no finite samples in $samples`,
    ({ samples }) => {
      expect(gaussian_kde(samples)).toStrictEqual({ grid: [], density: [], bandwidth: 0 })
    },
  )

  test.each([1, 1e-4, 1e-15])(
    `resolves a narrow peak beside a distant outlier (bandwidth=%s)`,
    (bandwidth) => {
      const samples = [
        ...Array.from({ length: 2048 }, (_, idx) => ((idx % 7) * bandwidth) / 10),
        1e8,
      ]
      const { grid, density } = gaussian_kde(samples, {
        bandwidth,
        n_points: 25,
        range: [-bandwidth, bandwidth],
        max_samples: samples.length,
      })
      const reference = ref_density(samples, grid, bandwidth)
      expect_density_close(density, reference)
      expect(density[12]).toBeGreaterThan(0)
    },
  )

  test.each([undefined, 2049])(
    `normalizes extreme bandwidths (max_samples=%s)`,
    (max_samples) => {
      for (const [bandwidth, step, expected] of [
        [Number.MIN_VALUE, 0, [0, Infinity, 0]],
        [5e-309, 1e-320, [0, 7.978845608028655e307, 0]],
        [1e308, 1, Array(3).fill(3.989422804014326e-309)],
      ] as const) {
        const { density } = gaussian_kde(
          Array.from({ length: 2049 }, (_, idx) => (idx % 2) * step),
          { bandwidth, range: [-1, 1], n_points: 3, max_samples },
        )
        for (const [idx, value] of expected.entries()) {
          if (value === 0 || value === Infinity) expect(density[idx]).toBe(value)
          // Two f64 epsilons for finite peaks, two subnormal ULPs for wide kernels.
          else
            expect(Math.abs(density[idx] - value)).toBeLessThanOrEqual(
              Math.max(2 * Number.EPSILON * Math.abs(value), 2 * Number.MIN_VALUE),
            )
        }
      }
    },
  )

  test(`keeps binned densities finite when the data span is subnormal`, () => {
    const samples = Array.from({ length: 2048 }, (_, idx) => (idx % 2 ? 1e-320 : 0))
    const options = { bandwidth: 1, n_points: 20, max_samples: samples.length }
    const { grid, density } = gaussian_kde(samples, options)
    expect(grid).toHaveLength(options.n_points)
    expect(density).toHaveLength(options.n_points)
    const reference = ref_density(samples, grid, 1)
    // Binning multiplies each kernel by its count; the reference adds it N times.
    // Bound the accumulation error by N * f64 epsilon, relative to the density.
    for (let idx = 0; idx < grid.length; idx++) {
      expect(Math.abs(density[idx] - reference[idx])).toBeLessThanOrEqual(
        samples.length * Number.EPSILON * reference[idx],
      )
    }
  })

  const invalid_values = {
    bandwidth: [0, -1, NaN, Infinity],
    max_samples: [0, -1, 1.5, NaN],
    n_points: [1, 2.5, NaN, Infinity],
    cut: [-1, NaN],
    points_per_bandwidth: [0, NaN],
  }
  test.each(
    Object.entries(invalid_values).flatMap(([key, values]) =>
      values.map((value) => ({ [key]: value })),
    ),
  )(`rejects invalid options %j`, (options) => {
    expect(() => gaussian_kde([1, 2, 3], options)).toThrow(RangeError)
  })
})
