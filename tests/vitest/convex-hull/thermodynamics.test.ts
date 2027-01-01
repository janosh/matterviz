import {
  compute_e_above_hull,
  compute_e_above_hull_nd,
  compute_e_form_per_atom,
  compute_lower_hull_nd,
  compute_quickhull_nd,
  decompose_hull_composition,
  find_lowest_energy_unary_refs,
  get_energy_per_atom,
  get_convex_hull_stats,
  has_absolute_energy,
  get_hull_decomposition,
  normalize_hull_composition_keys,
  process_hull_entries,
  process_hull_for_stats,
  system_fractions,
} from '#lib/convex-hull/thermodynamics.ts'
import { filter_entries_at_temperature } from '#lib/convex-hull/helpers.ts'
import {
  compute_hull_model,
  process_model_entries,
  to_model_composition,
} from '#lib/convex-hull/model.ts'
import type { PhaseData } from '#lib/convex-hull/types.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { inverse_3x3, mul_3x3_vec3, solve_linear_system } from '#lib/math.ts'
import { describe, expect, test, vi } from 'vite-plus/test'
import { make_rng, max_abs_error } from '../numeric-helpers.ts'
import { limit_math_spread } from '../setup.ts'
import { load_json, make_phase } from '../test-fixtures.ts'

const make_elem = (element: string, energy = -1.0) =>
  make_phase({ [element]: 1 }, energy, { entry_id: element })

describe(`normalize_hull_composition_keys`, () => {
  test.each([
    [{ 'Fe2+': 1, 'O2-': 2 }, { Fe: 1, O: 2 }, `strips oxidation states`],
    [{ 'V4+': 1, V: 2, 'V3+': 0.5 }, { V: 3.5 }, `merges duplicate elements`],
    [{ Fe: 1, O: 0, Li: -1, Na: NaN, K: Infinity }, { Fe: 1 }, `filters invalid amounts`],
    [{ Fe2O3: 0 }, {}, `non-positive amounts are dropped before the key is checked`],
    // pymatgen Composition.as_dict() species forms passed through by the Python package
    [{ 'Fe2+,spin=5': 1, 'Fe3+,spin=-5': 2, 'O2-': 4 }, { Fe: 3, O: 4 }, `spin suffixes`],
    [{ 'Fe2.5+': 2, 'O2-': 5 }, { Fe: 2, O: 5 }, `fractional oxidation states`],
    [{ 'Li+': 1, 'Cl-': 1 }, { Li: 1, Cl: 1 }, `unit charges without a digit`],
    [{ D: 2, T: 1, 'H+': 1, O: 2 }, { H: 4, O: 2 }, `hydrogen isotopes map to H`],
    [{ 'D+': 1, 'T2-': 1 }, { H: 2 }, `charged isotopes`],
  ])(`%s → %o (%s)`, (input, expected, _desc) => {
    expect(normalize_hull_composition_keys(input)).toStrictEqual(expected)
  })

  test.each([
    [{ 'X0+': 1, Li: 1, O: 1 }, { Li: 1, O: 1 }, `X0+`],
    [{ Xa: 2, Fe: 1 }, { Fe: 1 }, `Xa`],
    [{ 'Xx2+,spin=1': 1, Fe: 1 }, { Fe: 1 }, `Xx2+,spin=1`],
    [{ 'Xe2+': 1, X: 1 }, { Xe: 1 }, `X`],
  ] as [Record<string, number>, Record<string, number>, string][])(
    `skips pymatgen DummySpecies %o with a warning (%s)`,
    (input, expected, key) => {
      const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
      expect(normalize_hull_composition_keys(input)).toStrictEqual(expected)
      expect(warn).toHaveBeenCalledOnce()
      expect(warn.mock.calls[0][0]).toContain(`DummySpecies key "${key}"`)
    },
  )

  test.each([
    [{ Fe2O3: 1 }, `compound-like key`],
    [{ '12345': 1 }, `numeric key`],
    [{ Zz: 1 }, `unknown symbol`],
    [{ fe: 1 }, `lowercase symbol`],
    [{ 'Fe2+,spin=': 1 }, `spin without a value`],
    [{ 'Fe2+spin=5': 1 }, `spin without the comma`],
    [{ 'Fe++': 1 }, `doubled charge sign`],
  ] as [Record<string, number>, string][])(
    `throws on %o (%s) instead of guessing an element`,
    (input) => {
      expect(() => normalize_hull_composition_keys(input)).toThrow(
        /Unrecognized composition key/,
      )
    },
  )

  test(`pseudo-components replace element validation when given`, () => {
    const components = [`BaO`, `TiO2`]
    expect(normalize_hull_composition_keys({ BaO: 0.4, TiO2: 0.6 }, components)).toStrictEqual(
      { BaO: 0.4, TiO2: 0.6 },
    )
    expect(() => normalize_hull_composition_keys({ Ba: 1 }, components)).toThrow(
      /expected one of the components BaO, TiO2/,
    )
    const pseudo_compositions: Record<string, number>[] = [{ BaO: 1 }, { BaO: 0.5, TiO2: 0.5 }]
    const processed = process_hull_entries(
      pseudo_compositions.map((composition, idx) => ({ composition, energy: -0.3 * idx })),
      components,
    )
    expect(processed.elements).toStrictEqual([`BaO`, `TiO2`])
  })
})

describe(`process_hull_entries`, () => {
  test(`normalizes keys, drops empty compositions and collects sorted elements`, () => {
    const entries: PhaseData[] = [
      make_phase({ 'Fe3+': 1, 'O2-': 2 }, -4.0),
      make_phase({ Li: 0 }, -4.0),
      make_phase({ O: 1 }, -2.0),
    ]
    const result = process_hull_entries(entries)
    expect(result.entries.map((entry) => entry.composition)).toStrictEqual([
      { Fe: 1, O: 2 },
      { O: 1 },
    ])
    expect(result.elements).toStrictEqual([`Fe`, `O`])
  })
})

describe(`get_energy_per_atom`, () => {
  // oxfmt-ignore
  test.each([
    [`energy_per_atom when present`, make_phase({ Fe: 2 }, -3.0), -3.0],
    [`energy / atoms when energy_per_atom missing`, { composition: { Fe: 2, O: 1 }, energy: -9.0 }, -3.0],
    [`MP total-energy correction`, { composition: { Ni: 9, O: 13 }, energy: -22 * 4.643, correction: -22 * 1.445 }, -6.088],
    [`correction on energy_per_atom`, make_phase({ Fe: 2 }, -3.0, { correction: -1.0 }), -3.5],
  ])(`%s`, (_desc, entry, expected) => {
    expect(get_energy_per_atom(entry)).toBeCloseTo(expected, 10)
  })

  // each used to come out finite: 0 eV for missing energies, energy / 1e-12 for no atoms
  // oxfmt-ignore
  test.each([
    [`E_form only`, { composition: { Li: 1, O: 1 }, e_form_per_atom: -1.2 }],
    [`correction without energy`, { composition: { Li: 1 }, correction: -0.5 }],
    [`empty composition`, { composition: {}, energy: -1.0 }],
    [`negative atom count`, { composition: { Li: -1 }, energy: -1.0 }],
    [`non-finite explicit EPA`, { composition: { Li: 1 }, energy: -1, energy_per_atom: Number.NaN }],
    [`non-finite total energy`, { composition: { Li: 1 }, energy: Number.POSITIVE_INFINITY }],
  ])(`non-finite for %s`, (_desc, entry) => {
    expect(Number.isFinite(get_energy_per_atom(entry))).toBe(false)
  })
})

describe(`compute_e_form_per_atom`, () => {
  const el_refs = { Fe: make_phase({ Fe: 1 }, -4.0), O: make_phase({ O: 1 }, -2.0) }
  const fe_corrected = { Fe: make_phase({ Fe: 1 }, -3.0, { correction: -1.0 }) }
  test.each([
    [`FeO at -7.0 eV/atom`, make_phase({ Fe: 1, O: 1 }, -7.0), el_refs, -4],
    // corrections are total-energy (eV) values: -9 + 1 = -8 eV → -4 eV/atom
    [`corrections`, make_phase({ Fe: 2 }, -4.5, { correction: 1.0 }), fe_corrected, 0],
    [`missing reference element`, make_phase({ Fe: 1, Li: 1 }, -5.0), el_refs, null],
    [`empty composition`, make_phase({}, -5.0), el_refs, null],
    // no absolute energy used to read as 0 eV, giving E_form = -Σ x_e E_e = 3 eV/atom
    [`entry without energy`, { composition: { Fe: 1, O: 1 } }, el_refs, null],
    [
      `reference without energy`,
      make_phase({ Fe: 1, O: 1 }, -7.0),
      { ...el_refs, O: { composition: { O: 1 } } },
      null,
    ],
  ])(`%s`, (_desc, entry, refs, expected) => {
    expect(compute_e_form_per_atom(entry, refs)).toStrictEqual(
      expected === null ? null : expect.closeTo(expected, 10),
    )
  })
})

// energy: 0 next to a nonzero E_form used to read as an E_form-only placeholder, though a
// real total (e.g. on a shifted energy scale) can be exactly 0 eV
test.each([
  [{ energy: 0, e_form_per_atom: 0 }, true],
  [{ energy: 0, e_form_per_atom: -0.5 }, true],
  [{ energy_per_atom: 0, e_form_per_atom: 0.2 }, true],
  [{ e_form_per_atom: -0.5 }, false],
  [{}, false],
])(`has_absolute_energy(%o) = %s`, (fields, expected) => {
  expect(has_absolute_energy({ composition: { Li: 1 }, ...fields })).toBe(expected)
})

describe(`find_lowest_energy_unary_refs`, () => {
  test.each([NaN, -Infinity, Infinity])(
    `selects finite unary references, ignoring %s`,
    (invalid_energy) => {
      const entries = [
        make_phase({ Fe: 1 }, invalid_energy),
        make_phase({ Li: 1 }, invalid_energy),
        make_phase({ Fe: 1 }, -3.5),
        make_phase({ O: 0, Fe: 1 }, -4.0),
        make_phase({ O: 1 }, -2.0),
        make_phase({ O: 1 }, -2.5),
        make_phase({ Fe: 1, O: 1 }, -6.0),
      ]
      const refs = find_lowest_energy_unary_refs(entries)
      expect(Object.keys(refs)).toStrictEqual([`Fe`, `O`])
      expect([refs.Fe.energy_per_atom, refs.O.energy_per_atom]).toStrictEqual([-4.0, -2.5])
    },
  )

  // an excluded entry is still drawn, but shifting the formation-energy zero by it moved
  // every plotted E_form (FeO -0.8 instead of -0.9 eV/atom), so it is never a reference,
  // not even for an element that has nothing else
  test(`an exclude_from_hull unary is never a reference`, () => {
    const entries = [
      make_phase({ Fe: 1 }, -8.5, { exclude_from_hull: true }),
      make_phase({ Fe: 1 }, -8.3),
      make_phase({ O: 1 }, -5.1, { exclude_from_hull: true }),
    ]
    const refs = find_lowest_energy_unary_refs(entries)
    expect(Object.keys(refs)).toStrictEqual([`Fe`])
    expect(refs.Fe.energy_per_atom).toBe(-8.3)
  })

  test.each([false, true])(
    `ranks E_form-only unaries by E_form, below absolute-energy ones (reversed: %s)`,
    (reversed) => {
      const e_form_only = (element: string, e_form: number) =>
        ({
          composition: { [element]: 1 },
          e_form_per_atom: e_form,
          entry_id: `${element}${e_form}`,
        }) as PhaseData
      const entries = [
        ...[0.05, 0, 0.1].map((e_form) => e_form_only(`Li`, e_form)),
        e_form_only(`Na`, -0.3),
        make_phase({ Na: 1 }, -1.3, { entry_id: `Na-abs` }),
        make_phase({ Na: 1 }, -1.2),
      ]
      const refs = find_lowest_energy_unary_refs(reversed ? entries.toReversed() : entries)
      expect([refs.Li.entry_id, refs.Na.entry_id]).toStrictEqual([`Li0`, `Na-abs`])
    },
  )
})

// Brute-force lower hull energy at `query`: min over all (d+1)-subsets containing the
// query's projection of the barycentric interpolation (spatial dim d = coords - 1)
function prepare_brute_force_e_hull(
  points: number[][],
  dim: number,
): (query: number[]) => number {
  const simplexes: { verts: number[][]; matrix: number[][]; inverse: Matrix3x3 | null }[] = []
  const visit = (start: number, chosen: number[]) => {
    if (chosen.length === dim + 1) {
      const verts = chosen.map((idx) => points[idx])
      const matrix = Array.from({ length: dim }, (_, row) =>
        verts.slice(1).map((vert) => vert[row] - verts[0][row]),
      )
      // Singularity depends only on the matrix. Reuse the same 3x3 inverse/multiply
      // operations as solve_linear_system, without rebuilding an inverse for every query.
      if (!solve_linear_system(matrix, Array(dim).fill(0))) return
      const inverse = dim === 3 ? inverse_3x3(matrix as Matrix3x3) : null
      simplexes.push({ verts, matrix, inverse })
      return
    }
    for (let idx = start; idx < points.length; idx++) visit(idx + 1, [...chosen, idx])
  }
  visit(0, [])
  return (query) => {
    let best = Infinity
    for (const { verts, matrix, inverse } of simplexes) {
      const rhs = Array.from({ length: dim }, (_, row) => query[row] - verts[0][row])
      const lambda = inverse
        ? mul_3x3_vec3(inverse, rhs as Vec3)
        : solve_linear_system(matrix, rhs)
      if (!lambda) continue
      const weights = [1 - lambda.reduce((sum, val) => sum + val, 0), ...lambda]
      if (weights.every((val) => val >= -1e-9)) {
        best = Math.min(
          best,
          weights.reduce((sum, weight, idx) => sum + weight * verts[idx][dim], 0),
        )
      }
    }
    return best
  }
}

// Deterministic RNG so failures reproduce
const rand = make_rng(12345)
// Random point in the composition simplex (reduced coords) with a random energy
const random_point = (spatial_dim: number, energy: number): number[] => {
  const weights = Array.from({ length: spatial_dim + 1 }, () => -Math.log(rand() + 1e-12))
  const total = weights.reduce((sum, val) => sum + val, 0)
  return [...weights.slice(1).map((val) => val / total), energy]
}
const corners = (spatial_dim: number): number[][] =>
  Array.from({ length: spatial_dim + 1 }, (_, corner_idx) => {
    const corner = Array(spatial_dim + 1).fill(0)
    if (corner_idx > 0) corner[corner_idx - 1] = 1
    return corner
  })

describe(`N-dimensional quickhull`, () => {
  test.each([2, 3, 4, 5])(
    `dim=%i: lower hull + e_above_hull agree with brute force to 1e-10 on random point sets`,
    (dim) => {
      const spatial_dim = dim - 1
      let max_diff = 0
      // Brute force evaluates C(n_points, dim) simplexes per query (~10k in 4D, ~12k in 5D
      // with fewer points), so fewer trials
      const n_trials = { 4: 3, 5: 1 }[dim] ?? 8
      const n_random = dim === 5 ? 12 : 18
      for (let trial = 0; trial < n_trials; trial++) {
        const points = [
          ...corners(spatial_dim),
          ...Array.from({ length: n_random }, () =>
            random_point(spatial_dim, 0.2 - 2 * rand()),
          ),
        ]
        // Duplicate point and a same-composition polymorph 0.3 eV higher
        points.push(
          [...points[6]],
          [...points[5].slice(0, spatial_dim), points[5][spatial_dim] + 0.3],
        )
        const facets = compute_lower_hull_nd(points)
        expect(facets.length).toBeGreaterThan(0)
        for (const facet of facets) {
          expect(facet.vertex_indices).toHaveLength(dim)
          expect(facet.normal.at(-1)).toBeLessThan(0)
        }
        // above the hull (E = 0 >= every hull energy) and below it (negative raw distances)
        const queries = [
          ...points,
          ...Array.from({ length: 10 }, () => random_point(spatial_dim, 0)),
          ...Array.from({ length: 5 }, () => random_point(spatial_dim, -3)),
        ]
        const distances = compute_e_above_hull_nd(queries, facets, points)
        const reference_hull = prepare_brute_force_e_hull(points, spatial_dim)
        for (const [idx, query] of queries.entries()) {
          const reference = query[spatial_dim] - reference_hull(query)
          max_diff = Math.max(max_diff, Math.abs(distances[idx] - reference))
        }
        expect(distances.slice(-5).every((dist) => dist < 0)).toBe(true)
      }
      expect(max_diff).toBeLessThan(1e-10)
    },
  )

  test(`full hull of a simplex has dim+1 facets in 2D..6D`, () => {
    for (let dim = 2; dim <= 6; dim++) {
      const simplex = [...corners(dim - 1), [...Array(dim - 1).fill(1 / dim), -1]]
      expect(compute_quickhull_nd(simplex)).toHaveLength(dim + 1)
      // The dim facets touching the bottom apex point down; the top face (all corners at
      // E = 0) is horizontal and excluded
      expect(compute_lower_hull_nd(simplex)).toHaveLength(dim)
    }
  })

  test.each([
    [`fewer than dim+1 points`, [0, 1].map((x_val) => [x_val, 0])],
    [`co-hyperplanar (all E = 0)`, [0, 1, 0.5].map((x_val) => [x_val, 0])],
    [`collinear in 3D`, [0, 1, 2, 3].map((val) => [val, val, val])],
    [`empty`, []],
  ])(`returns no facets for %s`, (_desc, points) => {
    expect(compute_quickhull_nd(points)).toStrictEqual([])
  })

  test(`throws on mixed dimensions`, () => {
    expect(() => compute_quickhull_nd([[0, 0], [1]])).toThrow(`dimension mismatch`)
  })

  // Facet count is combinatorial in BOTH the point count and the dimension, and only the
  // running count bounds it: unguarded, 500 points in 8D built 1.16M facets over 210 s
  test(`throws once the facet budget is spent`, () => {
    const rng = make_rng(42)
    // Points in convex position (on a paraboloid), so every one of them is a hull vertex
    const points = Array.from({ length: 120 }, () => {
      const spatial = Array.from({ length: 5 }, () => rng())
      return [...spatial, spatial.reduce((sum, val) => sum + (val - 0.5) ** 2, 0)]
    })
    expect(compute_quickhull_nd(points).length).toBeGreaterThan(2000)
    expect(() => compute_quickhull_nd(points, 2000)).toThrow(
      /120 points in 6D built \d+ facets, past the 2000 budget/,
    )
  })

  test(`compute_e_above_hull_nd: NaN outside the hull's composition domain, without facets, or for NaN queries`, () => {
    const points = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0.3, 0.3, -1],
    ]
    const facets = compute_lower_hull_nd(points)
    const [outside, degenerate, nan_query] = [
      compute_e_above_hull_nd([[2, 2, 0]], facets, points)[0],
      compute_e_above_hull_nd([[0.3, 0.3, 0]], [], points)[0],
      compute_e_above_hull_nd([[0.3, NaN, 0]], facets, points)[0],
    ]
    expect([outside, degenerate, nan_query].every(Number.isNaN)).toBe(true)
    // Inside: the apex sits 1 eV below the E = 0 corner plane; the apex itself scores 0
    expect(compute_e_above_hull_nd([[0.3, 0.3, 0]], facets, points)[0]).toBeCloseTo(1, 12)
    expect(compute_e_above_hull_nd([[0.3, 0.3, -1]], facets, points)[0]).toBeCloseTo(0, 12)
  })

  test(`compute_e_above_hull_nd: coplanar facets tie, the one containing the query wins`, () => {
    // Flat unit square split into two triangles on the same E = 0 plane; (0.2, 0.8) lies only
    // in the second, so picking the first tied facet would call the query uncovered (NaN)
    const points = [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ]
    const facets = [
      { vertex_indices: [0, 1, 2], normal: [0, 0, -1], offset: 0 },
      { vertex_indices: [0, 2, 3], normal: [0, 0, -1], offset: 0 },
    ]
    expect(compute_e_above_hull_nd([[0.2, 0.8, 0.5]], facets, points)).toStrictEqual([0.5])
  })

  test(`duplicate compositions: duplicates score 0, the higher polymorph its energy gap`, () => {
    const points = [
      [0, 0],
      [1, 0],
      [0.5, -1],
      [0.5, -1],
      [0.5, -0.5],
    ]
    const facets = compute_lower_hull_nd(points)
    expect(facets).toHaveLength(2)
    const dist = compute_e_above_hull_nd(points, facets, points)
    expect(dist.map((val) => Math.round(val * 1e9) / 1e9)).toStrictEqual([0, 0, 0, 0, 0.5])
    // the hull energy is computed once per composition: the 3 x = 0.5 points cost one scan,
    // and -0 shares the x = 0 scan
    const solver = vi.spyOn(math, `solve_linear_system`)
    compute_e_above_hull_nd(points.slice(0, 3), facets, points)
    const n_unique_solves = solver.mock.calls.length
    solver.mockClear()
    const repeats = compute_e_above_hull_nd([...points, [0, 0.3], [-0, 0.3]], facets, points)
    expect(repeats.slice(0, points.length)).toStrictEqual(dist)
    expect(repeats.at(-1)).toBe(repeats.at(-2))
    expect(repeats.at(-1)).toBeCloseTo(0.3, 12)
    expect(solver).toHaveBeenCalledTimes(n_unique_solves)
  })
})

describe(`compute_e_above_hull`, () => {
  const fe_o_refs: PhaseData[] = [make_elem(`Fe`, -4.0), make_elem(`O`, -2.0)]
  const fe_o_feo_refs = [...fe_o_refs, make_phase({ Fe: 1, O: 1 }, -7.5, { entry_id: `FeO` })]
  // only an Fe reference + precomputed E_form: the O corner is synthesized at 0
  const fe_feo_refs = [
    make_phase({ Fe: 1 }, 0, { entry_id: `Fe`, e_form_per_atom: 0 }),
    make_phase({ Fe: 1, O: 1 }, -1, { entry_id: `FeO`, e_form_per_atom: -1 }),
  ]
  // no facets (two points in 2D): the hull is the line through the unaries, not E_form = 0
  const off_zero_refs = [
    make_phase({ Fe: 1 }, -8, { e_form_per_atom: 0.2, entry_id: `Fe` }),
    make_phase({ O: 1 }, -5, { e_form_per_atom: 0, entry_id: `O` }),
  ]
  // every point on the tilted plane E = 0.3 x_Fe: facet-less, so that plane is the hull
  const tilted_refs = [
    make_phase({ Fe: 1 }, -8, { e_form_per_atom: 0.3, entry_id: `Fe` }),
    make_phase({ Li: 1 }, -2, { e_form_per_atom: 0, entry_id: `Li` }),
    make_phase({ O: 1 }, -5, { e_form_per_atom: 0, entry_id: `O` }),
    make_phase({ Fe: 1, O: 1 }, -5, { e_form_per_atom: 0.15, entry_id: `FeO` }),
  ]
  const fe_polymorphs = [0.1, 0.2].map((e_form) =>
    make_phase({ Fe: 1 }, -8, { e_form_per_atom: e_form, entry_id: `Fe-${e_form}` }),
  )

  // oxfmt-ignore
  test.each([
    [`unary polymorph 0.5 eV/atom above the lowest`,
      make_phase({ Fe: 1 }, -3.5, { entry_id: `Fe-high` }),
      [make_phase({ Fe: 1 }, -4.0, { entry_id: `Fe-stable` })], 0.5],
    [`oxidation-state keys normalized against plain-symbol refs`,
      make_phase({ 'Fe2+': 1, 'O2-': 1 }, -6.5, { entry_id: `FeO-charged` }), fe_o_feo_refs, 1],
    // tie-line FeO (x=0.5, -1) → synthetic O corner (x=1, 0) gives -0.5 at x=0.75
    [`missing unary refs become E_form = 0 corners`,
      make_phase({ Fe: 1, O: 3 }, 0, { entry_id: `FeO3`, e_form_per_atom: -0.25 }), fe_feo_refs,
      0.25],
    [`precomputed e_form_per_atom wins over recomputation`,
      make_phase({ Fe: 1, O: 1 }, -6.0, { entry_id: `FeO`, e_form_per_atom: 0.5 }), fe_o_refs, 0.5],
    [`facet-less hull: off-zero unary is on it`, off_zero_refs[0], off_zero_refs, 0],
    // 0.3 above the tie-line midpoint 0.1
    [`facet-less hull: distance to the tilted line`,
      make_phase({ Fe: 1, O: 1 }, -5, { e_form_per_atom: 0.3, entry_id: `FeO` }), off_zero_refs, 0.2
    ],
    [`tilted plane: compound on it`, tilted_refs[3], tilted_refs, 0],
    // plane at x_Fe = 0.25 is 0.075
    [`tilted plane: distance above it`,
      make_phase({ Li: 1, Fe: 1, O: 2 }, -5, { e_form_per_atom: 0.175, entry_id: `LiFeO2` }),
      tilted_refs, 0.1],
    // the lowest unary is the hull, even off E_form = 0
    [`lone unary off zero`, fe_polymorphs[0], [fe_polymorphs[0]], 0],
    [`unary polymorph above an off-zero ground state`, fe_polymorphs[1], fe_polymorphs, 0.1],
  ])(`%s`, (_desc, query, refs, expected) => {
    expect(compute_e_above_hull(query, refs)).toBeCloseTo(expected, 10)
  })

  test(`the lowest unary can occur beyond the function argument limit`, () => {
    limit_math_spread(16)
    const refs = Array<PhaseData>(16).fill(fe_polymorphs[1])
    expect(compute_e_above_hull(fe_polymorphs, [...refs, fe_polymorphs[0]])).toStrictEqual([
      0, 0.1,
    ])
  })

  test(`binary: interpolates hull tie-line, on-hull entries ≈ 0`, () => {
    // Hull: Fe (x=0, e_form 0) — FeO (x=0.5, e_form -4.5) — O (x=1, e_form 0)
    const results = compute_e_above_hull(
      [
        make_phase({ Fe: 1, O: 1 }, -6.5, { entry_id: `FeO-unstable` }), // e_form -3.5 → 1.0
        make_phase({ Fe: 3, O: 1 }, -5.25, { entry_id: `Fe3O` }), // tie-line -2.25, e_form -1.75
        make_phase({ Fe: 1 }, -4.0, { entry_id: `Fe-test` }),
        make_phase({ Fe: 1 }, -3.5, { entry_id: `Fe-high` }),
      ],
      fe_o_feo_refs,
    )
    expect(results).toHaveLength(4)
    for (const [idx, expected] of [1.0, 0.5, 0, 0.5].entries())
      expect(results[idx]).toBeCloseTo(expected, 10)
  })

  // results are positional, so entries that used to share a result key (same entry_id, or
  // no id with equal composition, energy and structure) each keep their own distance
  test(`returns one distance per entry in input order, duplicates included`, () => {
    const structure = { sites: [] }
    const twin = make_phase({ Fe: 1, O: 1 }, -6.5, { structure })
    const entries = [
      twin,
      { ...twin },
      make_phase({ Fe: 1 }, -3.5, { entry_id: `x` }),
      make_phase({ Fe: 1, O: 1 }, -7.5, { entry_id: `x` }),
    ]
    expect(compute_e_above_hull(entries, fe_o_feo_refs)).toStrictEqual([1, 1, 0.5, 0])
  })

  // Near-coplanar entries leave quickhull sliver facets whose planes overshoot the covering
  // facet by more than HULL_EPS away from them, which used to make stable Li2Fe read NaN
  test(`near-coplanar ternary entries all get finite hull distances`, () => {
    const entries = [
      ...[`Li`, `Fe`, `O`].map((el) => make_phase({ [el]: 1 }, 0, { entry_id: el })),
      make_phase({ Li: 4, Fe: 2 }, -0.199999998, { entry_id: `Li2Fe` }),
      make_phase({ Li: 2, Fe: 2 }, -0.1999999982, { entry_id: `LiFe` }),
      make_phase({ Li: 2, Fe: 1, O: 4 }, -0.1999999995, { entry_id: `Li2FeO4` }),
      make_phase({ Li: 2, Fe: 3, O: 1 }, -0.1999999994, { entry_id: `Li2Fe3O` }),
    ]
    const results = compute_e_above_hull(entries, entries)
    // an LP reference puts every entry on the hull; the gaps are ~1e-9 eV/atom
    expect(results).toHaveLength(entries.length)
    for (const [idx, dist] of results.entries())
      expect(Math.abs(dist), entries[idx].entry_id).toBeLessThan(1e-8)
  })

  // All-zero elemental refs make the hull the tie-plane at 0; a compound below it shapes the
  // hull (a polymorph 0.5 eV/atom higher lands exactly 0.5 above), an excluded one must not
  test.each([
    [[`Fe`, `O`]],
    [[`Li`, `Fe`, `O`]],
    [[`Li`, `Fe`, `P`, `O`]],
    [[`Li`, `Na`, `K`, `Rb`, `Cs`]],
  ])(`%j: compounds shape the elemental tie-plane unless exclude_from_hull`, (els) => {
    const comp = Object.fromEntries(els.map((element) => [element, 1]))
    const elem_refs = els.map((element) => make_elem(element, 0))
    const e_hull = (energy: number, refs: PhaseData[]) =>
      compute_e_above_hull(make_phase(comp, energy, { entry_id: `q` }), refs)
    expect(e_hull(0.5, elem_refs)).toBeCloseTo(0.5, 10)
    expect(e_hull(-0.2, elem_refs)).toBe(0)
    const stable = make_phase(comp, -1.0, { entry_id: `stable-compound` })
    expect(e_hull(-0.5, [...elem_refs, stable])).toBeCloseTo(0.5, 10)
    // below the tie-plane → clamped to 0 (~1.0 if the excluded compound counted)
    const excluded = make_phase(comp, -2.0, { entry_id: `excluded`, exclude_from_hull: true })
    expect(e_hull(-1.0, [...elem_refs, excluded])).toBeCloseTo(0, 10)
  })

  // oxfmt-ignore
  test.each([
    [`empty refs`, make_elem(`Fe`), [], /cannot be empty/],
    [`missing element`, make_phase({ Li: 1 }, -2.0), [make_elem(`Fe`)], /not present in reference/],
    [
      `unrecognized key`,
      make_phase({ Fe2O3: 1 }, -6.5),
      fe_o_feo_refs,
      /Unrecognized composition key/,
    ],
  ] as const)(`throws for %s`, (_desc, entry, refs, err) => {
    expect(() => compute_e_above_hull(entry, [...refs])).toThrow(err)
  })

  test(`empty input → [] and unplaceable entries → NaN`, () => {
    expect(compute_e_above_hull([], fe_o_refs)).toStrictEqual([])
    expect(compute_e_above_hull([], [])).toStrictEqual([]) // nothing to place, so no hull needed
    // Neither an explicit formation energy nor a reference system with no atoms may throw.
    const empty = [make_phase({}), make_phase({ Fe: 0 }, 0, { e_form_per_atom: -0.1 })]
    for (const refs of [empty, fe_o_refs, [...fe_o_refs, make_elem(`Li`, -2)]])
      expect(compute_e_above_hull(empty, refs)).toStrictEqual([NaN, NaN])
  })
})

// Hull invariants on Materials Project quaternaries (with their ternary and binary sub-systems,
// whose hulls are faces of the full hull) and an analytic quinary. Round-off on these ~1 eV
// distances measures <= 1.6e-14 (~70 eps), so invariants hold to 1e-12.
describe(`hull invariants`, () => {
  const site_dir = `${import.meta.dirname}/../../../src/site/convex-hull/quaternaries`
  const subsystem = (entries: PhaseData[], elements: string[]) => {
    const element_set = new Set(elements)
    return entries.filter((entry) =>
      Object.entries(entry.composition).every(
        ([element, amt]) => amt <= 0 || element_set.has(element),
      ),
    )
  }
  // raw energies only, so every check recomputes E_form and the hull from scratch
  const strip_cached = (entries: PhaseData[]): PhaseData[] =>
    entries.map(
      ({ e_above_hull: _hull, is_stable: _stable, e_form_per_atom: _e_form, ...rest }) => rest,
    )
  const fixtures: [string, PhaseData[]][] = []
  for (const name of [`Li-Co-Ni-O`, `Na-Fe-P-O`]) {
    const entries = load_json<PhaseData[]>(`${site_dir}/${name}.json.gz`)
    const [el_a, el_b, , el_d] = name.split(`-`)
    fixtures.push(
      [name, entries],
      [`${el_a}-${el_b}-${el_d}`, subsystem(entries, [el_a, el_b, el_d])],
      [`${el_b}-${el_d}`, subsystem(entries, [el_b, el_d])],
    )
  }
  // Each fixture's stripped entries and their hull distances, computed on first use and shared
  // by the tests below that perturb the input and compare against that reference
  const references = new Map<PhaseData[], { entries: PhaseData[]; dists: number[] }>()
  const reference_of = (raw: PhaseData[]) => {
    const cached = references.get(raw)
    if (cached) return cached
    const entries = strip_cached(raw)
    const reference = { entries, dists: compute_e_above_hull(entries, entries) }
    references.set(raw, reference)
    return reference
  }

  // Smoke check against the pymatgen e_above_hull shipped with the demo data, from the stored
  // e_form_per_atom and recomputed from raw energy + correction
  test.each(fixtures)(`%s: e_above_hull matches the shipped values`, (_name, entries) => {
    const shipped = entries.map((entry) => entry.e_above_hull ?? NaN)
    const with_e_form = entries.map(
      ({ e_above_hull: _hull, is_stable: _stable, ...rest }) => rest,
    )
    for (const results of [
      compute_e_above_hull(with_e_form, with_e_form),
      reference_of(entries).dists,
    ]) {
      expect(max_abs_error(results, shipped)).toBeLessThan(1e-10)
      for (const [idx, entry] of entries.entries()) {
        expect(results[idx] < 1e-6, entry.entry_id).toBe(entry.is_stable)
      }
    }
  })

  // Independent oracle: the hull energy at an entry's composition is the LP minimum over all
  // phase mixtures there, so E_form - LP minimum must equal the quickhull distance
  test.each(fixtures)(
    `%s: quickhull distances equal E_form minus the LP hull`,
    (_name, raw) => {
      const { entries, dists } = reference_of(raw)
      const model = compute_hull_model(entries, { energy_source_mode: `on-the-fly` })
      expect(model.entries).toHaveLength(entries.length) // all real, no synthetic corners
      const lp_dists = model.entries.map(
        ({ composition, e_form_per_atom }) =>
          (e_form_per_atom ?? NaN) -
          (decompose_hull_composition(composition, model.entries, model.elements)?.energy ??
            NaN),
      )
      const model_dists = model.entries.map((entry) => entry.e_above_hull ?? NaN)
      expect(max_abs_error(lp_dists, model_dists)).toBeLessThan(1e-12)
      expect(max_abs_error(lp_dists, dists)).toBeLessThan(1e-12)
    },
  )

  // Per-element reference shifts E += Σ n_el δ_el cancel in E_form, so distances can't move
  test.each(fixtures)(`%s: distances invariant under per-element μ shifts`, (_name, raw) => {
    const { entries, dists } = reference_of(raw)
    const rng = make_rng(7)
    const elements = [...new Set(entries.flatMap((entry) => Object.keys(entry.composition)))]
    const shifts = Object.fromEntries(elements.map((el) => [el, 10 * (rng() - 0.5)]))
    const shifted = entries.map((entry) => ({
      ...entry,
      energy:
        (entry.energy ?? NaN) +
        Object.entries(entry.composition).reduce(
          (sum, [el, amt]) => sum + amt * shifts[el],
          0,
        ),
    }))
    expect(max_abs_error(compute_e_above_hull(shifted, shifted), dists)).toBeLessThan(1e-12)
  })

  test.each(fixtures)(`%s: distances invariant under entry order`, (_name, raw) => {
    const { entries, dists } = reference_of(raw)
    const rng = make_rng(7)
    const order = entries.map((_, idx) => idx).toSorted(() => rng() - 0.5)
    const permuted = order.map((idx) => entries[idx])
    const restored: number[] = Array(entries.length).fill(NaN)
    for (const [pos, dist] of compute_e_above_hull(permuted, permuted).entries()) {
      restored[order[pos]] = dist
    }
    expect(max_abs_error(restored, dists)).toBeLessThan(1e-12)
  })

  // 1:1 mixtures of random entry pairs, 0.5 eV/atom above the mixture (itself >= the hull),
  // can't touch the hull: other distances stay put and theirs are >= 0.5
  test.each(fixtures)(
    `%s: entries above the hull leave other distances unchanged`,
    (_name, raw) => {
      const { entries, dists } = reference_of(raw)
      const rng = make_rng(7)
      const total = (entry: PhaseData) => (entry.energy ?? NaN) + (entry.correction ?? 0)
      const above = Array.from({ length: 20 }, (_, idx): PhaseData => {
        const [entry_a, entry_b] = [0, 1].map(
          () => entries[Math.floor(rng() * entries.length)],
        )
        const composition: Record<string, number> = { ...entry_a.composition }
        for (const [el, amt] of Object.entries(entry_b.composition)) {
          composition[el] = (composition[el] ?? 0) + amt
        }
        const n_atoms = Object.values(composition).reduce((sum, amt) => sum + amt, 0)
        const energy = total(entry_a) + total(entry_b) + 0.5 * n_atoms
        return { composition, energy, entry_id: `above-${idx}` }
      })
      const extended = [...entries, ...above]
      const extended_dists = compute_e_above_hull(extended, extended)
      expect(max_abs_error(extended_dists.slice(0, entries.length), dists)).toBeLessThan(1e-12)
      expect(Math.min(...extended_dists.slice(entries.length))).toBeGreaterThanOrEqual(
        0.5 - 1e-12,
      )
    },
  )

  // Li-Na-K-Rb-Cs: corners at 0 and LiNaKRbCs at -0.1 eV/atom span a cone, so the lower hull
  // is E_hull(x) = -0.5 min_el x_el (-0.1 at the centroid x_el = 0.2, 0 on every face)
  const quinary_elements = [`Li`, `Na`, `K`, `Rb`, `Cs`] as const
  // oxfmt-ignore
  const quinary_rows: [Record<string, number>, number][] = [
    ...quinary_elements.map((el): [Record<string, number>, number] => [{ [el]: 1 }, 0]),
    [{ Li: 1, Na: 1, K: 1, Rb: 1, Cs: 1 }, -0.1], [{ Li: 1, Na: 1, K: 1, Rb: 1, Cs: 1 }, 0.02],
    [{ Li: 1, Na: 1, K: 1, Rb: 1, Cs: 1 }, 0.06], [{ Li: 2, Na: 1, K: 1, Rb: 1, Cs: 1 }, -0.2 / 6],
    [{ Li: 2, Na: 1, K: 1, Rb: 1, Cs: 1 }, 0.15 / 6], [{ Li: 1, Na: 2, K: 2, Rb: 1, Cs: 1 }, -0.15 / 7],
    [{ Li: 1, Na: 1, K: 2, Rb: 2, Cs: 1 }, -0.1 / 7], [{ Li: 1, Na: 1, K: 3, Cs: 1 }, 0.01], // on a face
  ]
  const quinary = quinary_rows.map(([composition, e_form_per_atom], idx): PhaseData => ({
    composition,
    e_form_per_atom,
    entry_id: `quinary-${idx}`,
  }))
  test(`Li-Na-K-Rb-Cs quinary matches the analytic hull -0.5 min_el x_el`, () => {
    const analytic = quinary.map(({ composition, e_form_per_atom }) => {
      const n_atoms = Object.values(composition).reduce((sum, amt) => sum + amt, 0)
      const min_frac = Math.min(
        ...quinary_elements.map((el) => (composition[el] ?? 0) / n_atoms),
      )
      return (e_form_per_atom ?? NaN) + 0.5 * min_frac
    })
    // exact up to a few eps of the ~0.1 eV energies
    expect(max_abs_error(compute_e_above_hull(quinary, quinary), analytic)).toBeLessThan(1e-14)
  })

  // Φ = E + correction - μ_O n_O per non-O atom: the Legendre transform written out by hand
  const li_co_ni_o = strip_cached(load_json<PhaseData[]>(`${site_dir}/Li-Co-Ni-O.json.gz`))
  const o_ref = Math.min(
    ...li_co_ni_o
      .filter(({ composition }) => Object.keys(composition).join(``) === `O`)
      .map(
        ({ composition, energy, correction }) =>
          ((energy ?? NaN) + (correction ?? 0)) / (composition.O ?? NaN),
      ),
  )
  const grand_by_hand = (mu_o: number) => {
    const grand = li_co_ni_o.flatMap(({ composition, energy, correction, entry_id }) => {
      const { O: n_o = 0, ...closed } = composition
      if (Object.keys(closed).length === 0) return []
      const grand_energy = (energy ?? NaN) + (correction ?? 0) - mu_o * n_o
      return [{ composition: closed, energy: grand_energy, entry_id }]
    })
    const dists = compute_e_above_hull(grand, grand)
    return new Map(grand.map(({ entry_id }, idx) => [entry_id ?? ``, dists[idx]]))
  }
  const grand_model = (mu_o: number) => {
    const model = compute_hull_model(li_co_ni_o, { open_elements: { O: mu_o } })
    expect(model.elements.toSorted()).toStrictEqual([`Co`, `Li`, `Ni`])
    const real = model.entries.filter((entry) => !entry.is_synthetic)
    // names keep the full formula; open-only entries (O2) leave the system
    expect(real.find((entry) => entry.composition.O)).toBeUndefined()
    expect(real.some((entry) => entry.name === `LiCoO2`)).toBe(true)
    return real
  }

  test.each([0, -1.5, -3])(
    `Li-Co-Ni-O at μ_O = ref %s eV equals the Legendre transform`,
    (delta) => {
      const expected = grand_by_hand(o_ref + delta)
      const real = grand_model(o_ref + delta)
      expect(real.map((entry) => entry.entry_id ?? ``).toSorted()).toStrictEqual(
        [...expected.keys()].toSorted(),
      )
      const by_hand = real.map(({ entry_id }) => expected.get(entry_id ?? ``) ?? NaN)
      const dists = real.map(({ e_above_hull }) => e_above_hull ?? NaN)
      expect(max_abs_error(dists, by_hand)).toBeLessThan(1e-12)
      expect(real.map(({ is_stable }) => is_stable)).toStrictEqual(
        by_hand.map((dist) => dist < 1e-6),
      )
    },
  )

  // μ_O → -∞: oxides cost ~|Δμ| per O atom, so the O-free Li-Co-Ni subsystem hull remains
  test(`Li-Co-Ni-O at μ_O = ref - 100 eV reduces to the Li-Co-Ni hull`, () => {
    const real = grand_model(o_ref - 100)
    const o_free = li_co_ni_o.filter((entry) => !entry.composition.O)
    const sub_dists = compute_e_above_hull(o_free, o_free)
    const by_id = new Map(real.map((entry) => [entry.entry_id, entry.e_above_hull ?? NaN]))
    const o_free_dists = o_free.map(({ entry_id }) => by_id.get(entry_id) ?? NaN)
    expect(max_abs_error(o_free_dists, sub_dists)).toBeLessThan(1e-12)
    const oxide_dists = real.flatMap((entry) =>
      entry.full_composition?.O ? [entry.e_above_hull ?? NaN] : [],
    )
    expect(oxide_dists.length).toBeGreaterThan(0)
    expect(Math.min(...oxide_dists)).toBeGreaterThanOrEqual(26) // measured 26.13
  })

  // G(T) projects like the energy, so a temperature applied after the projection still counts:
  // LiFeO at μ_O = -1 has Φ = 3 G(T) + 1 eV over its 2 non-O atoms
  test(`open_elements projects G(T) to grand potentials per non-open atom`, () => {
    const lifeo = make_phase({ Li: 1, Fe: 1, O: 1 }, -2, {
      entry_id: `LiFeO`,
      temperatures: [300, 600],
      free_energies: [-2, 0],
    })
    const refs = [`Li`, `Fe`, `O`].map((element) => make_elem(element, 0))
    const { entries } = process_model_entries([...refs, lifeo], undefined, { O: -1 })
    const grand = entries.filter((entry) => entry.entry_id === `LiFeO`)
    expect(grand[0]).toMatchObject({
      energy: -5,
      free_energies: [-2.5, 0.5],
      full_composition: { Li: 1, Fe: 1, O: 1 },
    })
    // oxfmt-ignore
    for (const [temperature, energy] of [[300, -5], [600, 1], [450, -2]]) {
      const [at_temp] = filter_entries_at_temperature(grand, temperature)
      expect(at_temp.energy, `${temperature} K`).toBeCloseTo(energy, 12)
    }
  })

  // open_elements fails fast instead of drawing a hull from invalid grand potentials
  const li_fe_o = (energy: Partial<PhaseData>, unaries = [`Fe`, `Li`, `O`]) => [
    ...unaries.map((element) => make_elem(element, 0)),
    { composition: { Fe: 1, Li: 1, O: 2 }, entry_id: `compound`, ...energy },
  ]
  const absolute = { energy: -12 }
  test.each([
    [li_fe_o(absolute), { open_elements: { O: NaN } }, `μ of O must be finite`],
    [
      li_fe_o(absolute),
      { open_elements: { O: -3 }, components: [`Fe`, `Li`, `O`] },
      `cannot be combined with components`,
    ],
    [li_fe_o(absolute, [`Li`, `O`]), { open_elements: { O: -3 } }, `reference for Fe`],
    [li_fe_o(absolute), { open_elements: { O: -3, S: -2 } }, `open element S is in no entry`],
    [
      li_fe_o({ e_form_per_atom: -1 }),
      { open_elements: { O: -3 } },
      `needs absolute energies, entry compound`,
    ],
  ])(`open_elements rejects %#: %s`, (entries, options, message) => {
    expect(() => compute_hull_model(entries, options)).toThrow(message)
  })

  type Keys = { components?: readonly string[]; open_elements?: Record<string, number> }
  // element compositions in model keys: component amounts solve A x = b with x >= 0, open
  // elements drop out; null when the system can't make the composition
  test.each([
    [{ Li: 2, Co: 1, O: 2 }, { components: [`CoO`, `Li2O`] }, { CoO: 1, Li2O: 1 }],
    [{ Li: 4, Co: 1, O: 3 }, { components: [`CoO`, `Li2O`] }, { CoO: 1, Li2O: 2 }],
    [{ Co: 1, O: 1 }, { components: [`CoO`, `Li2O`] }, { CoO: 1 }],
    [{ Li: 1, Co: 1 }, { components: [`CoO`, `Li2O`] }, null], // no O to pair with
    [{ Co: 1 }, { components: [`CoO`, `Li2O`] }, null],
    [{ Li: 2, O: 2 }, { components: [`CoO`, `Li2O`] }, null], // excess O
    [{ Na: 1, Cl: 1 }, { components: [`CoO`, `Li2O`] }, null],
    [{ Li: 1, Co: 1, O: 2 }, { open_elements: { O: -3 } }, { Li: 1, Co: 1 }],
    [{ O: 2 }, { open_elements: { O: -3 } }, null],
    [{ Li: 1, Co: 1, O: 2 }, {}, { Li: 1, Co: 1, O: 2 }],
  ] as const)(`to_model_composition(%j, %j) = %j`, (composition, options: Keys, expected) => {
    const model = to_model_composition(composition, options.components, options.open_elements)
    expect(model === null).toBe(expected === null)
    expect(Object.keys(model ?? {}).toSorted()).toStrictEqual(
      Object.keys(expected ?? {}).toSorted(),
    )
    for (const [key, amount] of Object.entries(expected ?? {})) {
      expect(model?.[key as keyof typeof model]).toBeCloseTo(amount, 12)
    }
  })

  // a formula has several amount vectors over dependent components (Li4O3 = Li2O + Li2O2)
  test.each([
    [[`Li2O`, `Li2O2`, `Li4O3`], `Li4O3 = 1 Li2O + 1 Li2O2`],
    [[`Li2O`, `LiO`, `Li4O2`], `Li4O2 = 2 Li2O`],
  ])(`to_model_composition rejects dependent components %j`, (components, relation) => {
    expect(() => to_model_composition({ Li: 6, O: 4 }, components, undefined)).toThrow(
      `components ${components.join(`, `)} are linearly dependent: ${relation}`,
    )
  })

  test(`single-entry mode matches batch mode`, () => {
    const batch = compute_e_above_hull(quinary, quinary)
    for (const [idx, entry] of quinary.entries())
      expect(compute_e_above_hull(entry, quinary)).toBe(batch[idx])
  })
})

describe(`get_convex_hull_stats`, () => {
  test(`arity counts, stability, energy stats, sorted system and empty/null cases`, () => {
    const entries: PhaseData[] = [
      make_phase({ Fe: 1 }, -4.0, { is_stable: true, e_form_per_atom: -1.0, e_above_hull: 0 }),
      make_phase({ O: 1 }, -2.0, { e_above_hull: 0, e_form_per_atom: -0.5 }),
      make_phase({ Fe: 1, O: 1 }, -6.0, { e_above_hull: 0.2, e_form_per_atom: -2.0 }),
      make_phase({ Fe: 1, O: 2 }, -7.0, { e_above_hull: 0.1, e_form_per_atom: -1.5 }),
      make_phase({ Li: 1, Fe: 1, O: 2 }, -8.0, { e_above_hull: 0.3, e_form_per_atom: -1.0 }),
      // a non-finite distance is unknown stability, kept out of the distance stats
      make_phase({ Li: 1, Fe: 1, P: 1, O: 1, Mn: 1 }, -8.0, { e_above_hull: Infinity }),
    ]
    const synthetic = { ...entries[0], is_synthetic: true, e_form_per_atom: -100 }
    const stats = get_convex_hull_stats([...entries, synthetic], [`O`, `Fe`, `Li`], 3)
    expect(stats).toStrictEqual({
      total: 6,
      unary: 2,
      binary: 2,
      ternary: 1,
      quaternary: 0,
      quinary_plus: 1,
      stable: 2,
      // the quinary has no finite hull distance: unknown, not unstable
      unstable: 3,
      unknown_stability: 1,
      elements: 3,
      chemical_system: `Li-Fe-O`,
      max_arity: 3,
      // The quinary has no formation energy. Its absolute energy must not enter this range.
      e_form_range: { min: -2, max: -0.5, avg: -1.2 },
      hull_distance: { max: 0.3, avg: expect.closeTo(0.12, 12) },
    })
    expect(get_convex_hull_stats([], [`Fe`], 3)).toBeNull()
    expect(get_convex_hull_stats([synthetic], [`Fe`], 1)).toBeNull()
    expect(get_convex_hull_stats([entries[5]], [`Fe`], 1)).toMatchObject({
      e_form_range: null,
      hull_distance: { max: 0, avg: 0 },
    })
  })

  test.each([
    [1, { unary: 1, binary: 0, ternary: 0, quaternary: 0 }],
    [2, { unary: 1, binary: 1, ternary: 0, quaternary: 0 }],
    [3, { unary: 1, binary: 1, ternary: 1, quaternary: 0 }],
    [4, { unary: 1, binary: 1, ternary: 1, quaternary: 1 }],
  ])(`max_arity=%s zeroes counts beyond the system dimensionality`, (max_arity, expected) => {
    const entries: PhaseData[] = [
      make_phase({ Fe: 1 }, -4.0),
      make_phase({ Fe: 1, O: 1 }, -5.0),
      make_phase({ Li: 1, Fe: 1, O: 1 }, -6.0),
      make_phase({ Li: 1, Fe: 1, P: 1, O: 1 }, -7.0),
    ]
    expect(get_convex_hull_stats(entries, [`Li`, `Fe`, `P`, `O`], max_arity)).toMatchObject(
      expected,
    )
  })
})

describe(`process_hull_for_stats`, () => {
  test(`computes formation energies + hull distances, keeps precomputed e_form`, () => {
    expect(process_hull_for_stats([])).toBeNull()
    const entries: PhaseData[] = [
      make_phase({ Fe: 1 }, -4.0, { entry_id: `Fe` }),
      make_phase({ O: 1 }, -2.0, { entry_id: `O` }),
      make_phase({ Fe: 1, O: 1 }, -2.5, { entry_id: `FeO` }), // tie-line -3.0 → 0.5 above
      make_phase({ Fe: 1, O: 3 }, -3.5, { entry_id: `FeO3`, e_form_per_atom: 1 }), // would be -1 if recomputed
    ]
    expect(process_hull_for_stats(entries)).toMatchObject({
      entries: [
        { entry_id: `Fe`, is_element: true, is_stable: true, e_above_hull: 0 },
        { entry_id: `O`, is_element: true, is_stable: true, e_above_hull: 0 },
        { entry_id: `FeO`, is_stable: false, e_form_per_atom: 0.5, e_above_hull: 0.5 },
        { entry_id: `FeO3`, is_stable: false, e_form_per_atom: 1, e_above_hull: 1 },
      ],
      phase_stats: { total: 4, unary: 2, binary: 2, stable: 2 },
    })
  })

  test(`exclude_from_hull entries don't shape the hull but are still scored`, () => {
    const entries: PhaseData[] = [
      make_phase({ Li: 1 }, 0, { entry_id: `Li` }),
      make_phase({ Fe: 1 }, 0, { entry_id: `Fe` }),
      make_phase({ Li: 1, Fe: 1 }, -0.5, { entry_id: `LiFe`, exclude_from_hull: true }),
      make_phase({ Li: 1, Fe: 2 }, -0.1, { entry_id: `LiFe2` }),
    ]
    // LiFe2 (-0.1) sits on the Li-Fe tie-line (else ~0.233 above the Li-LiFe-Fe hull);
    // LiFe is scored (below hull → 0) but never counted stable
    expect(process_hull_for_stats(entries)?.entries.slice(-2)).toMatchObject([
      { entry_id: `LiFe`, e_above_hull: 0, is_stable: false },
      { entry_id: `LiFe2`, e_above_hull: 0, is_stable: true },
    ])
  })

  // Anonymous polymorphs at the same composition must keep their own distances in order.
  test.each([
    {
      system: `binary`,
      entries: [
        make_elem(`Fe`, -4.0),
        make_elem(`O`, -2.0),
        make_phase({ Fe: 1, O: 1 }, -3.0), // on the tie-line
        make_phase({ Fe: 1, O: 1 }, -2.5), // 0.5 above
      ],
    },
    {
      system: `ternary`,
      entries: [
        make_elem(`Li`, 0),
        make_elem(`Fe`, 0),
        make_elem(`O`, 0),
        make_phase({ Li: 1, Fe: 1, O: 2 }, -1.0),
        make_phase({ Li: 1, Fe: 1, O: 2 }, -0.5),
      ],
    },
  ])(
    `scores same-composition polymorphs without entry_id distinctly ($system)`,
    ({ entries }) => {
      const compounds = process_hull_for_stats(entries)?.entries.filter(
        (entry) => !entry.is_element,
      )
      expect(compounds?.map((entry) => entry.e_above_hull)).toStrictEqual([0, 0.5])
      expect(compute_e_above_hull(entries, entries).slice(-2)).toStrictEqual([0, 0.5])
    },
  )
})

describe(`hull decomposition`, () => {
  // Random entries on 2-4 element systems: every unstable entry's decomposition must mix back
  // to its composition at exactly its formation energy minus its hull distance
  test.each([
    [[`Li`, `O`], 1],
    [[`Li`, `Na`, `O`], 2],
    [[`Li`, `Na`, `Cl`, `O`], 3],
  ])(`%j: products reproduce composition and hull energy`, (elements, seed) => {
    const rng = make_rng(seed)
    const entries = [
      ...elements.map((element) => make_elem(element, 0)),
      ...Array.from({ length: 40 }, (_, idx) => {
        const composition = Object.fromEntries(
          elements.map((element) => [element, Math.floor(rng() * 4)]),
        )
        if (Object.values(composition).every((amount) => amount === 0)) composition.O = 1
        return make_phase(composition, -2 * rng(), { entry_id: `e${idx}` })
      }),
    ]
    const model = compute_hull_model(entries, { energy_source_mode: `on-the-fly` })
    const unstable = model.entries.filter((entry) => (entry.e_above_hull ?? 0) > 1e-6)
    expect(unstable.length).toBeGreaterThan(5)
    const fractions = (entry: PhaseData) => system_fractions(entry.composition, model.elements)
    for (const entry of unstable) {
      const { energy, decomposition } = get_hull_decomposition(
        entry,
        model.entries,
        model.elements,
      ) ?? { energy: NaN, decomposition: [] }
      // hull distance comes from facet planes, the decomposition from an LP: measured ≤ 1.3e-15
      const hull_energy = (entry.e_form_per_atom ?? NaN) - (entry.e_above_hull ?? NaN)
      expect(energy).toBeCloseTo(hull_energy, 12)
      expect(decomposition.every(({ phase }) => phase.is_stable)).toBe(true)
      expect(decomposition.length).toBeLessThanOrEqual(elements.length)
      const mixed = elements.map((_, el_idx) =>
        decomposition.reduce(
          (sum, { phase, atom_fraction }) =>
            sum + atom_fraction * (fractions(phase)?.[el_idx] ?? NaN),
          0,
        ),
      )
      expect(mixed).toStrictEqual(fractions(entry)?.map((val) => expect.closeTo(val, 9)))
    }
  })

  // a filtered dataset's cached distances can come from a larger reference set: the probe
  // follows the lower hull of the entries given, not their cached stability
  test(`the probe minimizes over every finite entry, ignoring cached stability`, () => {
    const elements = [`Li`, `Fe`] as const
    const entries = [
      make_phase({ Li: 1 }, 0, { e_form_per_atom: 0, e_above_hull: 0 }),
      make_phase({ Fe: 1 }, 0, { e_form_per_atom: 0, e_above_hull: 0 }),
      make_phase({ Li: 1, Fe: 1 }, -1, { e_form_per_atom: -1, e_above_hull: 0.2 }),
      make_phase({ Li: 1, Fe: 3 }, -2, { e_form_per_atom: NaN, e_above_hull: 0 }),
    ]
    const result = decompose_hull_composition({ Li: 1, Fe: 1 }, entries, elements)
    expect(result?.energy).toBeCloseTo(-1, 12)
    expect(result?.decomposition).toStrictEqual([
      { phase: entries[2], atom_fraction: expect.closeTo(1, 12) },
    ])
  })

  // hover probes solve on the lowest polymorph per composition (thousands of same-composition
  // polymorphs in descending energy made Bland's rule pivot through each), built once per entries
  test(`the probe solves on one candidate per composition, cached per entries array`, () => {
    const elements = [`Li`, `Fe`] as const
    let reads = 0
    const polymorph = (composition: Record<string, number>, e_form: number) =>
      Object.defineProperty(make_phase(composition, e_form), `e_form_per_atom`, {
        get: () => (reads++, e_form),
      })
    const entries = [
      polymorph({ Li: 1 }, 0),
      polymorph({ Fe: 1 }, 0),
      // Li2Fe2 is LiFe normalized: the lowest of all 2000 wins
      ...Array.from({ length: 2000 }, (_, idx) =>
        polymorph(idx % 2 ? { Li: 1, Fe: 1 } : { Li: 2, Fe: 2 }, -idx / 2000),
      ),
    ]
    const solve = vi.spyOn(math, `solve_linear_program`)
    const result = decompose_hull_composition({ Li: 1, Fe: 1 }, entries, elements)
    const [[costs]] = solve.mock.calls
    solve.mockRestore()
    expect(costs).toHaveLength(3) // Li, Fe and the lowest LiFe, not all 2002 entries
    expect(result?.decomposition).toStrictEqual([
      { phase: entries.at(-1), atom_fraction: expect.closeTo(1, 12) },
    ])
    const reads_first = reads
    expect(
      decompose_hull_composition({ Li: 1, Fe: 3 }, entries, elements)?.energy,
    ).toBeCloseTo(-1999 / 2000 / 2, 12)
    expect(reads).toBe(reads_first) // the second probe reuses the candidates
  })

  test(`stable entries, excluded entries and entries outside the system`, () => {
    const elements = [`Li`, `O`] as const
    const model = compute_hull_model(
      [
        make_elem(`Li`, 0),
        make_elem(`O`, 0),
        make_phase({ Li: 2, O: 1 }, -2, { entry_id: `li2o` }),
        // excluded and below the hull: must never be offered as a product
        make_phase({ Li: 1, O: 1 }, -5, { entry_id: `x`, exclude_from_hull: true }),
      ],
      { energy_source_mode: `on-the-fly` },
    )
    const decompose = (entry: PhaseData) =>
      get_hull_decomposition(entry, model.entries, [...elements])
    const li2o = model.entries.find((entry) => entry.entry_id === `li2o`)
    expect(li2o?.is_stable && decompose(li2o)).toBeNull()
    const above = { e_form_per_atom: -0.5, e_above_hull: 0.5 }
    expect(decompose(make_phase({ Li: 1, Na: 1 }, -1, above))).toBeNull()
    expect(system_fractions({ Li: 1, O: 3 }, [...elements])).toStrictEqual([0.25, 0.75])
    const lio2 = decompose(make_phase({ Li: 1, O: 2 }, -0.5, above))
    expect(lio2?.decomposition.map(({ phase }) => phase.entry_id)).toStrictEqual([`O`, `li2o`])
    // composition probe: any composition, a stable entry's own included
    const probe = (composition: Record<string, number>) =>
      decompose_hull_composition(composition, model.entries, [...elements])
    expect(probe({ Li: 4, O: 2 })?.decomposition).toStrictEqual([
      { phase: li2o, atom_fraction: expect.closeTo(1, 12) },
    ])
    // 3/4 Li2O + 1/4 O by atoms at -2 eV/atom, never the excluded LiO below it
    expect(probe({ Li: 1, O: 1 })?.energy).toBeCloseTo(0.75 * -2, 12)
    expect(probe({ Li: 1, Na: 1 })).toBeNull()
  })

  // Probes off every entry: the LP mixture must equal the facet-plane hull energy there, which
  // compute_hull_model reports for an excluded zero-E_form marker as -e_above_hull
  test.each([
    [[`Li`, `O`], 4],
    [[`Li`, `Na`, `O`], 5],
    [[`Li`, `Na`, `Cl`, `O`], 6],
  ])(`%j: probes at arbitrary compositions match the facet hull`, (elements, seed) => {
    const rng = make_rng(seed)
    const entries = [
      ...elements.map((element) => make_elem(element, 0)),
      ...Array.from({ length: 30 }, (_, idx) =>
        make_phase(
          Object.fromEntries(elements.map((element) => [element, 1 + Math.floor(rng() * 3)])),
          -2 * rng(),
          { entry_id: `e${idx}` },
        ),
      ),
    ]
    const probes = Array.from({ length: 10 }, () =>
      Object.fromEntries(elements.map((element) => [element, 0.05 + rng()])),
    )
    const markers = probes.map((composition, idx) =>
      make_phase(composition, 0, { entry_id: `probe${idx}`, exclude_from_hull: true }),
    )
    const model = compute_hull_model([...entries, ...markers], {
      energy_source_mode: `on-the-fly`,
    })
    for (const [idx, composition] of probes.entries()) {
      const marker = model.entries.find((entry) => entry.entry_id === `probe${idx}`)
      const result = decompose_hull_composition(composition, model.entries, model.elements)
      expect(result?.energy).toBeCloseTo(-(marker?.e_above_hull ?? NaN), 9)
      const total = result?.decomposition.reduce((sum, item) => sum + item.atom_fraction, 0)
      expect(total).toBeCloseTo(1, 9)
    }
  })
})
