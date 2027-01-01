// Tests for colormap LUTs and scalar-to-vertex-color mapping
import {
  auto_color_scheme,
  compute_scalar_range,
  fit_value_range,
  is_signed_range,
  lut_index_fn,
  scalar_extrema,
  scalars_to_vertex_colors,
} from '#lib/isosurface/coloring.ts'
import { describe, expect, test } from 'vite-plus/test'

const viridis_opts = {
  color_scale: `interpolateViridis` as const,
  value_range: [0, 10] as [number, number],
  fallback_color: `#ff0000`,
}

const rgb_at = (colors: Float32Array, idx: number): number[] => [
  colors[idx * 3],
  colors[idx * 3 + 1],
  colors[idx * 3 + 2],
]

describe(`scalars_to_vertex_colors`, () => {
  test(`RdBu runs red → near-white → blue across the range, one triplet per scalar`, () => {
    const colors = scalars_to_vertex_colors(new Float32Array([0, 5, 10]), {
      ...viridis_opts,
      color_scale: `interpolateRdBu`,
    })
    expect(colors).toHaveLength(9)
    const [low, mid, high] = [0, 1, 2].map((idx) => rgb_at(colors, idx))
    expect(low[0]).toBeGreaterThan(5 * low[2]) // red end
    expect(mid.every((channel) => channel > 0.8)).toBe(true) // diverging midpoint
    expect(high[2]).toBeGreaterThan(5 * high[0]) // blue end
  })

  test(`outputs linear-space RGB (sRGB values from d3 are converted)`, () => {
    // Viridis start is #440154 in sRGB; Three.js vertex colors must be linear.
    // Linear conversion of (0x44, 0x01, 0x54)/255 ≈ (0.0578, 0.0003, 0.0888).
    const colors = scalars_to_vertex_colors(new Float32Array([0]), viridis_opts)
    expect([...colors]).toStrictEqual(
      [0.0578, 0.0003, 0.0888].map((val) => expect.closeTo(val, 3)),
    )
  })

  // an inverted range flips the colormap, a zero-span one maps everything to the mid color
  test(`maps range endpoints to LUT ends, clamps outside values, handles odd ranges`, () => {
    const colors = scalars_to_vertex_colors(new Float32Array([0, 10, -5, 25, 5]), viridis_opts)
    expect(rgb_at(colors, 2)).toStrictEqual(rgb_at(colors, 0)) // below range clamps to the start
    expect(rgb_at(colors, 3)).toStrictEqual(rgb_at(colors, 1)) // above range clamps to the end
    expect(rgb_at(colors, 0)).not.toStrictEqual(rgb_at(colors, 1))
    const remap = (value_range: [number, number]) =>
      scalars_to_vertex_colors(new Float32Array([0, 10]), { ...viridis_opts, value_range })
    const [flipped, flat] = [remap([10, 0]), remap([5, 5])]
    expect(rgb_at(flipped, 0)).toStrictEqual(rgb_at(colors, 1))
    expect(rgb_at(flipped, 1)).toStrictEqual(rgb_at(colors, 0))
    for (const idx of [0, 1]) expect(rgb_at(flat, idx)).toStrictEqual(rgb_at(colors, 4))
  })

  test.each([NaN, Infinity, -Infinity])(`%s scalars get the fallback`, (value) => {
    // #808080 is 0.502 in sRGB → ≈0.2158 linear (discriminates the two spaces)
    const colors = scalars_to_vertex_colors(new Float32Array([value]), {
      ...viridis_opts,
      fallback_color: `#808080`,
    })
    expect([...colors]).toStrictEqual(Array(3).fill(expect.closeTo(0.2158, 3)))
  })

  // color_scale type spaces values and palette_range clips the scheme, like the 2D plots
  test(`log type and palette_range match the linear full-palette colors they reduce to`, () => {
    const linear = scalars_to_vertex_colors(new Float32Array([0, 5, 10]), viridis_opts)
    const log = scalars_to_vertex_colors(new Float32Array([1, 10, 100, 0, -1]), {
      ...viridis_opts,
      color_scale: { type: `log` },
      value_range: [1, 100],
    })
    for (const idx of [0, 1, 2]) expect(rgb_at(log, idx)).toStrictEqual(rgb_at(linear, idx))
    // no log image: non-positive scalars get the fallback (#ff0000 is linear [1, 0, 0])
    for (const idx of [3, 4]) expect(rgb_at(log, idx)).toStrictEqual([1, 0, 0])
    const clipped = scalars_to_vertex_colors(new Float32Array([0, 10]), {
      ...viridis_opts,
      color_scale: { palette_range: [0.5, 1] },
    })
    expect(rgb_at(clipped, 0)).toStrictEqual(rgb_at(linear, 1))
    expect(rgb_at(clipped, 1)).toStrictEqual(rgb_at(linear, 2))
  })

  // the LUT position is resolve_color_scale's, so vertex colors and slice pixels match the
  // ColorBar: RdBu midpoint 0 over [-50, 200] puts 0 on the LUT center, not 0.2 of the way
  test.each([
    [{ midpoint: 0 }, [-50, 200], [-50, 0, 100, 200], [0, 128, 191, 255]],
    [{ type: `log` as const, midpoint: 1 }, [0.1, 100], [0.1, 1, 10, 0], [0, 128, 191, -1]],
    [{}, [-50, 200], [-50, 0, 200, NaN, Infinity], [0, 51, 255, -1, -1]],
  ] as const)(`lut_index_fn(%j over %j) maps %j to %j`, (config, range, values, expected) => {
    const lut_index = lut_index_fn({ scheme: `interpolateRdBu`, ...config }, [...range])
    expect(values.map(lut_index)).toStrictEqual(expected)
  })

  test(`fills a caller-provided output array in place when sizes match`, () => {
    const out = new Float32Array(6)
    const colors = scalars_to_vertex_colors(new Float32Array([0, 10]), viridis_opts, out)
    expect(colors).toBe(out)
    // Mismatched size allocates a fresh array instead
    const fresh = scalars_to_vertex_colors(new Float32Array([0, 5, 10]), viridis_opts, out)
    expect(fresh).not.toBe(out)
    expect(fresh).toHaveLength(9)
  })
})

// `auto` centres on zero only for signed data, `true` always does, `false` never does
test.each([
  { symmetric: `auto`, range: [-1, 3], expected: [-3, 3] },
  { symmetric: `auto`, range: [1, 3], expected: [1, 3] },
  { symmetric: `auto`, range: [-3, -1], expected: [-3, -1] },
  { symmetric: true, range: [1, 3], expected: [-3, 3] },
  { symmetric: true, range: [-3, -1], expected: [-3, 3] },
  { symmetric: false, range: [-1, 3], expected: [-1, 3] },
  { symmetric: false, range: [1, 3], expected: [1, 3] },
  { symmetric: undefined, range: [-1, 3], expected: [-3, 3] }, // default is auto
  { symmetric: undefined, range: [1, 3], expected: [1, 3] },
] as const)(
  `fit_value_range: symmetric=$symmetric: $range → $expected`,
  ({ symmetric, range, expected }) => {
    expect(fit_value_range(range[0], range[1], symmetric)).toStrictEqual(expected)
  },
)

// the symmetry modes themselves are fit_value_range's (tabled above)
// oxfmt-ignore
test.each([
  [`positive values keep [min, max]`, [[1, 2, 3]], {}, [1, 3]],
  [`mixed-sign values get symmetric range`, [[-2, 5]], {}, [-5, 5]],
  [`symmetric forces zero-centered range for one-signed samples`, [[2, 5]], { symmetric: true }, [-5, 5]],
  [`multiple arrays merge, non-finite values ignored`, [[1, NaN, 4], [2, Infinity, 8]], {}, [1, 8]],
  [`all-non-finite falls back to [0, 1]`, [[NaN, Infinity]], {}, [0, 1]],
  [`an empty lobe leaves the other range alone`, [[NaN], [3, 1, 7]], {}, [1, 7]],
  [`empty input falls back to [0, 1]`, [], {}, [0, 1]],
] as [string, number[][], { symmetric?: boolean }, number[]][])(
  `compute_scalar_range: %s`,
  (_label, arrays, options, expected) => {
    const scalar_arrays = arrays.map((values) => new Float32Array(values))
    expect(compute_scalar_range(scalar_arrays, options)).toStrictEqual(expected)
    const bounds = arrays.map(values => scalar_extrema([values]))
    expect(compute_scalar_range(bounds, options)).toStrictEqual(expected)
  },
)

test.each([
  { range: { min: -3, max: 5, abs_max: 5, mean: 0 }, signed: true },
  { range: { min: 0, max: 8, abs_max: 8, mean: 2 }, signed: false },
  // Tiny negative noise below 1% of abs_max doesn't count as signed
  { range: { min: -0.001, max: 8, abs_max: 8, mean: 2 }, signed: false },
  { range: { min: -8, max: 0.001, abs_max: 8, mean: -2 }, signed: false },
])(`is_signed_range: min=$range.min max=$range.max → $signed`, ({ range, signed }) => {
  expect(is_signed_range(range)).toBe(signed)
})

test.each([
  [`signed data gets diverging RdBu`, -3, `interpolateRdBu`],
  [`non-negative data gets Viridis`, 1, `interpolateViridis`],
])(`auto_color_scheme: %s`, (_label, min, scheme) => {
  expect(auto_color_scheme({ min, max: 5, abs_max: 5, mean: 1 })).toBe(scheme)
})
