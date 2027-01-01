import type { PhaseData } from '#lib/convex-hull/types.ts'
import {
  compute_hull_stability,
  get_arity,
  HULL_STABILITY_TOL,
  is_on_hull,
  is_unary_entry,
} from '#lib/convex-hull/entry-stability.ts'
import { default_hull_config, merge_hull_config } from '#lib/convex-hull/index.ts'
import { describe, expect, test } from 'vite-plus/test'

test(`merge_hull_config overrides defaults and merges colors one level deep`, () => {
  expect(merge_hull_config({})).toStrictEqual(default_hull_config)
  expect(merge_hull_config({ show_hull: false, colors: { stable: `#000` } })).toStrictEqual({
    ...default_hull_config,
    show_hull: false,
    colors: { ...default_hull_config.colors, stable: `#000` },
  })
})

test(`get_arity counts positive amounts only, is_unary_entry matches arity 1`, () => {
  const make = (composition: Record<string, number>) => ({ composition }) as PhaseData
  expect(get_arity(make({ A: 1, B: 0, C: -1 }))).toBe(1)
  expect(is_unary_entry(make({ A: 1, B: 0 }))).toBe(true)
  expect(is_unary_entry(make({ A: 1, B: 1 }))).toBe(false)
})

describe(`is_on_hull`, () => {
  const make = (overrides: Partial<PhaseData>) =>
    ({ composition: { A: 1 }, energy: -1, ...overrides }) as PhaseData

  // oxfmt-ignore
  test.each([
    [{ is_stable: true }, true, `explicitly stable`],
    [{ is_stable: true, e_above_hull: 0.5 }, true, `is_stable overrides large e_above_hull`],
    [{ e_above_hull: 0 }, true, `e_above_hull exactly 0`],
    [{ e_above_hull: 1e-7 }, true, `e_above_hull within default tolerance`],
    [{ e_above_hull: HULL_STABILITY_TOL }, true, `e_above_hull on tolerance boundary`],
    [{ e_above_hull: -1e-8 }, true, `negative e_above_hull (numerical noise)`],
    [{ e_above_hull: -0.1 }, false, `negative e_above_hull beyond tolerance`],
    [{ e_above_hull: 0.1 }, false, `e_above_hull above tolerance`],
    [{ is_stable: false, e_above_hull: 0 }, false, `is_stable false overrides e_above_hull`],
    [{}, false, `neither is_stable nor e_above_hull set`],
    [{ is_stable: false }, false, `is_stable false, no e_above_hull`],
    [{ exclude_from_hull: true, is_stable: true }, false, `excluded overrides is_stable`],
    [{ exclude_from_hull: true, e_above_hull: 0 }, false, `excluded overrides zero e_above_hull`],
    [{ exclude_from_hull: false, is_stable: true }, true, `not excluded, stable`],
  ] as [Partial<PhaseData>, boolean, string][])(`%o → %s (%s)`, (overrides, expected) => {
    expect(is_on_hull(make(overrides))).toBe(expected)
  })
})

describe(`compute_hull_stability`, () => {
  test.each([
    [`above hull`, 0.05, false, 0.05, false],
    [`above hull, excluded`, 0.05, true, 0.05, false],
    [`exactly on hull`, 0, false, 0, true],
    [`on hull but excluded`, 0, true, 0, false],
    [`within tol, clamped to 0`, 1e-7, false, 0, true],
    [`negative noise clamped to 0`, -1e-7, false, 0, true],
    [`negative noise, excluded → snapped to 0`, -1e-7, true, 0, false],
    [`below hull, excluded → raw preserved`, -0.05, true, -0.05, false],
    [`large negative clamped to 0`, -0.05, false, 0, true],
    // exactly at tol: not clamped (< is strict) but still stable (<= is inclusive)
    [`exactly at tol boundary`, HULL_STABILITY_TOL, false, HULL_STABILITY_TOL, true],
    [`above tol boundary`, HULL_STABILITY_TOL * 10, false, HULL_STABILITY_TOL * 10, false],
  ] as [string, number, boolean, number, boolean][])(
    `%s`,
    (_label, raw, excluded, expected_e, expected_stable) => {
      expect(compute_hull_stability(raw, excluded)).toStrictEqual({
        e_above_hull: expected_e,
        is_stable: expected_stable,
      })
    },
  )

  // unknown distance (degenerate hull / point outside projection / missing energy) must stay
  // undefined — not 0/stable — even when excluded, so it can't be mislabeled on-hull
  test.each([undefined, NaN, Infinity, -Infinity] as const)(
    `unknown distance %s -> undefined`,
    (raw) => {
      for (const excluded of [false, true]) {
        expect(compute_hull_stability(raw, excluded)).toStrictEqual({
          e_above_hull: undefined,
          is_stable: undefined,
        })
      }
    },
  )
})
