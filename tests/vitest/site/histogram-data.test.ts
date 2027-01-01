import * as utils from '#site/histogram-data.ts'
import type { Rng } from '#site/histogram-data.ts'
import { describe, expect, test } from 'vite-plus/test'

// stochastic functions are tested with shape/invariants, not exact values
describe(`histogram-data random generators`, () => {
  const size = 10
  const generators: readonly ((rng?: Rng) => number[])[] = [
    (rng) => Array.from({ length: size }, () => utils.box_muller(0, 1, rng)),
    (rng) => utils.generate_normal(size, 0, 1, rng),
    (rng) => utils.generate_signed_data(size, rng),
    (rng) => utils.generate_exponential(size, 1, rng),
    (rng) => utils.generate_uniform(size, 0, 1, rng),
    (rng) => utils.generate_log_normal(size, 0, 1, rng),
    (rng) => utils.generate_power_law(size, 2.5, 1, rng),
    (rng) => utils.generate_pareto(size, 1, 2, rng),
    (rng) => utils.generate_gamma(size, 2, 1, rng),
    (rng) => utils.generate_gamma(size, 2.5, 1, rng),
    (rng) => utils.generate_mixture(size, rng),
    (rng) => utils.generate_large_dataset(size, `normal`, rng),
    (rng) => utils.generate_large_dataset(size, `uniform`, rng),
    (rng) => utils.generate_sparse_data(size, rng),
    (rng) => utils.generate_scientific_data(size, rng),
    (rng) => utils.generate_bimodal(size, rng),
    (rng) => utils.generate_skewed(size, rng),
    (rng) => utils.generate_discrete(size, undefined, rng),
    (rng) => utils.generate_age_distribution(size, rng),
    (rng) => utils.generate_financial_data(size, undefined, rng),
    (rng) => utils.generate_mixed_data(size, rng),
    (rng) => utils.generate_complex_distribution(size, rng),
  ]

  // the seeds' first draws are the LCG's top state and exactly 0, which -log(1 - u) and
  // u^(-1/alpha) turned into Infinity
  test.each([undefined, 230538014, 2088216195])(`seed %s: right length, finite`, (seed) => {
    for (const make_array of generators) {
      const arr = make_array(seed === undefined ? undefined : utils.seeded_rng(seed))
      expect(arr).toHaveLength(size)
      expect(arr.every(Number.isFinite), String(arr)).toBe(true)
    }
  })

  test(`every generator is reproducible from a seeded rng and never touches Math.random`, () => {
    const forbidden_random = () => {
      throw new Error(`Math.random must not be used when an rng is supplied`)
    }
    const original_random = Math.random
    Math.random = forbidden_random
    try {
      for (const make_array of generators) {
        expect(make_array(utils.seeded_rng(7))).toStrictEqual(make_array(utils.seeded_rng(7)))
        expect(make_array(utils.seeded_rng(7))).not.toStrictEqual(
          make_array(utils.seeded_rng(8)),
        )
      }
    } finally {
      Math.random = original_random
    }
  })

  test.each([
    [() => utils.generate_normal(0), /Count must be positive/],
    [() => utils.generate_exponential(0, 1), /Count must be positive/],
    [() => utils.generate_exponential(1, 0), /Lambda must be positive/],
    [() => utils.generate_exponential(1, -1), /Lambda must be positive/],
    [() => utils.generate_uniform(0, 0, 1), /Count must be positive/],
    [() => utils.generate_uniform(1, 5, 5), /min_val must be less than max_val/],
    [() => utils.generate_uniform(1, 2, 1), /min_val must be less than max_val/],
    [() => utils.generate_gamma(0, 1, 1), /Count must be positive/],
    [() => utils.generate_gamma(1, 0, 1), /Alpha must be positive/],
    [() => utils.generate_gamma(1, 1, 0), /Beta must be positive/],
    [() => utils.generate_gamma(1, -1, 1), /Alpha must be positive/],
    [() => utils.generate_gamma(1, 1, -1), /Beta must be positive/],
    [() => utils.generate_large_dataset(0, `normal`), /Count must be positive/],
  ])(`throws on invalid parameters`, (thunk: () => unknown, regex: RegExp) => {
    expect(thunk).toThrow(regex)
  })

  // the fractional shape skipped Jöhnk's rejection step: Gamma(0.3, 0.5) averaged 0.66, not 0.6.
  // Bounds are 5 standard errors: σ/√n for the mean, σ²·√((κ - 1)/n), κ = 3 + 6/α, for the variance
  test.each([
    [0.3, 0.5],
    [0.5, 1],
    [2.5, 1],
    [3, 2],
    [2 - 1e-11, 1], // no fractional part: summed floor(α) = 1 exponentials, i.e. Gamma(1)
  ])(`generate_gamma(α=%d, β=%d) has mean α/β and variance α/β²`, (alpha, beta) => {
    const n_samples = 200_000
    const values = utils.generate_gamma(n_samples, alpha, beta, utils.seeded_rng(7))
    const mean = values.reduce((sum, val) => sum + val, 0) / n_samples
    const variance = values.reduce((sum, val) => sum + (val - mean) ** 2, 0) / n_samples
    const true_var = alpha / beta ** 2
    expect(Math.abs(mean - alpha / beta)).toBeLessThan(5 * Math.sqrt(true_var / n_samples))
    const var_se = true_var * Math.sqrt((2 + 6 / alpha) / n_samples)
    expect(Math.abs(variance - true_var)).toBeLessThan(5 * var_se)
  })

  test(`generate_discrete stays within the weighted support`, () => {
    const values = utils.generate_discrete(50, [0.2, 0.3, 0.5])
    for (const value of values) expect(value).toBeGreaterThanOrEqual(0.6)
    for (const value of values) expect(value).toBeLessThanOrEqual(3.4)
    for (const weights of [[], [-1, 1], [0, 0, 0]]) {
      expect(() => utils.generate_discrete(1, weights)).toThrow(/weight/i)
    }
  })

  // `state * 1103515245` in doubles passes 2^53 and drops low bits: compare to exact BigInt
  // steps. 230538014 steps to the top state 0x7fffffff, which used to draw exactly 1
  test.each([1, 12345, 2 ** 24 + 1, 0x7fffffff, 230538014])(
    `seed %i matches the exact 32-bit LCG and draws from [0, 1)`,
    (seed) => {
      let state = BigInt(seed)
      const exact_draws = Array.from({ length: 20 }, () => {
        state = (state * 1103515245n + 12345n) & 0x7fffffffn
        return Number(state) / 2 ** 31
      })
      const draws = Array.from({ length: 20 }, utils.seeded_rng(seed))
      expect(draws).toStrictEqual(exact_draws)
      expect(draws.every((value) => value >= 0 && value < 1)).toBe(true)
    },
  )
})
