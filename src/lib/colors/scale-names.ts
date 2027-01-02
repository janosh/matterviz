// d3 color scheme names and the ColorScale data guard, kept free of Svelte modules so worker
// bundles (settings validation in parse workers) can import them
import { is_plain_object } from 'svelte-widgets/utils'
import { color } from 'd3-color'
import { scaleLinear } from 'd3-scale'
import * as d3_sc from 'd3-scale-chromatic'
import type { Vec2 } from '#lib/math.ts'
import type { ColorScale, ColorStops } from '#lib/plot/core/types.ts'

// Color scale names are always the prefixed d3 export name (`interpolateViridis`), as used
// by get_d3_interpolator, the settings defaults and every dropdown value. Bare names are
// display only.
export type D3InterpolateName = keyof typeof d3_sc & `interpolate${string}`
const d3_interpolators = Object.fromEntries(
  Object.entries(d3_sc).filter(
    ([name, candidate]) => name.startsWith(`interpolate`) && typeof candidate === `function`,
  ),
) as Record<D3InterpolateName, (fraction: number) => string>
export const is_d3_interpolate_name = (name: string): name is D3InterpolateName =>
  Object.hasOwn(d3_interpolators, name)

// What is wrong with a list of color stops, or null. CSS variables can't be blended.
const color_stops_error = (stops: readonly unknown[]): string | null => {
  const placed = Array.isArray(stops[0])
  const pairs = stops.map((stop, idx): unknown[] =>
    placed ? (Array.isArray(stop) ? stop : []) : [idx / (stops.length - 1), stop],
  )
  if (pairs.length < 2) return `needs at least two colors`
  const bad = pairs.find(([, name]) => typeof name !== `string` || !color(name))
  if (bad) return `${JSON.stringify(bad[1])} is not a hex, rgb, hsl or named color`
  const fractions = pairs.map(([fraction]) => Number(fraction))
  const ascending = fractions.every((value, idx) => !idx || value >= fractions[idx - 1])
  return ascending && fractions[0] === 0 && fractions.at(-1) === 1
    ? null
    : `fractions must ascend from 0 to 1, got ${fractions.join(`, `)}`
}

// t in [0, 1] -> color, blended in RGB between the stops around it
export const color_stops_interpolator = (
  stops: ColorStops,
): ((fraction: number) => string) => {
  const error = color_stops_error(stops)
  if (error) throw new Error(`Invalid color_scale.scheme: ${error}`)
  const pairs = stops.map((stop, idx) =>
    typeof stop === `string` ? ([idx / (stops.length - 1), stop] as const) : stop,
  )
  return scaleLinear<string>()
    .domain(pairs.map(([fraction]) => fraction))
    .range(pairs.map(([, name]) => name))
    .clamp(true)
}

const is_pair = (
  value: unknown,
  is_item: (item: unknown) => boolean,
): value is [unknown, unknown] =>
  Array.isArray(value) && value.length === 2 && value.every(is_item)
// A palette slice: two distinct fractions in [0, 1], descending to run the scheme backwards
export const is_palette_range = (value: unknown): value is Vec2 =>
  is_pair(value, (end) => typeof end === `number` && end >= 0 && end <= 1) &&
  value[0] !== value[1]
const is_scale_type = (type: unknown): boolean =>
  [`linear`, `log`, `arcsinh`, `time`].some((name) => name === type) ||
  (is_plain_object(type) &&
    type.type === `arcsinh` &&
    Object.keys(type).every((key) => key === `type` || key === `threshold`) &&
    (type.threshold === undefined ||
      (typeof type.threshold === `number` && type.threshold > 0)))

// A valid ColorScale (saved settings, VS Code settings.json, untyped props): a scheme name or
// a ColorScaleConfig that resolve_value_range takes, whose scheme is a name, color stops or a
// function
export function is_color_scale(value: unknown): value is ColorScale {
  if (typeof value === `string`) return is_d3_interpolate_name(value)
  if (!is_plain_object(value)) return false
  const { type, scheme, value_range, palette_range, midpoint, symmetric, ...unknown_keys } =
    value
  const is_log = type === `log`
  return (
    Object.keys(unknown_keys).length === 0 &&
    (type === undefined || is_scale_type(type)) &&
    (scheme === undefined ||
      typeof scheme === `function` ||
      (Array.isArray(scheme) && color_stops_error(scheme) === null) ||
      (typeof scheme === `string` && is_d3_interpolate_name(scheme))) &&
    (value_range === undefined ||
      is_pair(value_range, (end) => end === null || Number.isFinite(end))) &&
    (palette_range === undefined || is_palette_range(palette_range)) &&
    (midpoint === undefined ||
      (typeof midpoint === `number` &&
        Number.isFinite(midpoint) &&
        (!is_log || midpoint > 0))) &&
    (symmetric === undefined ||
      symmetric === false ||
      (symmetric === true && !is_log && type !== `time`))
  )
}
export const get_d3_interpolator = (
  name: D3InterpolateName,
): ((fraction: number) => string) => {
  const interpolator = d3_interpolators[name]
  if (!interpolator) throw new Error(`Unknown D3 color interpolator: ${name}`)
  return interpolator
}
