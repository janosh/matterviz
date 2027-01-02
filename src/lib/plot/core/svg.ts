// SVG path and rendering utilities for plot components.

import type { Vec2, Vec4 } from '#lib/math.ts'
import { pairs } from 'd3-array'
import type { CurveFactory } from 'd3-shape'

// Build a closed SVG path for a violin (KDE density) shape.
// `grid_px` are value-axis pixel positions, `half_offsets_px` the category-axis half-widths
// (>= 0) at each grid point, `center` the category-axis center pixel. `orient(cross, val)`
// swaps coordinates for orientation (vertical: [cross, val], horizontal: [val, cross]).
// `both` mirrors density around the center; `positive`/`negative` draw one half against the
// center line. Linear interpolation between grid points (no curve overshoot).
export function violin_path(
  grid_px: readonly number[],
  half_offsets_px: readonly number[],
  center: number,
  side: `both` | `positive` | `negative`,
  orient: (cross: number, val: number) => Vec2,
): string {
  const n_pts = grid_px.length
  if (n_pts === 0) return ``
  const sign = side === `negative` ? -1 : 1
  const pts = grid_px.map((val_px, idx) =>
    orient(center + sign * half_offsets_px[idx], val_px),
  )
  // `both` returns down the mirrored side, a half violin along a straight inner edge
  if (side !== `both`) pts.push(orient(center, grid_px[n_pts - 1]), orient(center, grid_px[0]))
  else {
    for (let idx = n_pts - 1; idx >= 0; idx--) {
      pts.push(orient(center - half_offsets_px[idx], grid_px[idx]))
    }
  }
  return `M${pts.map(([x_pos, y_pos]) => `${x_pos},${y_pos}`).join(`L`)}Z`
}

// Generate SVG path for a bar with rounded corners on the "free" end (away from axis).
// For vertical bars, rounds top corners. For horizontal bars, rounds right corners.
// `flip` moves the rounding to the opposite end (bottom / left) for bars whose tip
// points the other way, i.e. negative values. The radius is clamped to half the bar's
// width and height so thin bars degrade to plain rectangles instead of self-intersecting arcs.
export function bar_path(
  coord_x: number,
  coord_y: number,
  width_value: number,
  height_value: number,
  radius: number,
  vertical = true,
  flip = false,
): string {
  const clamped_radius = Math.min(radius, width_value / 2, height_value / 2)
  if (!(clamped_radius > 0))
    return `M${coord_x},${coord_y}h${width_value}v${height_value}h${-width_value}Z`

  const sweep = flip ? 0 : 1
  if (vertical) {
    const y_start = flip ? coord_y : coord_y + height_value
    const y_arc = flip ? coord_y + height_value - clamped_radius : coord_y + clamped_radius
    const y_tip = flip ? coord_y + height_value : coord_y
    return `M${coord_x},${y_start}V${y_arc}A${clamped_radius},${clamped_radius} 0 0 ${sweep} ${coord_x + clamped_radius},${y_tip}H${
      coord_x + width_value - clamped_radius
    }A${clamped_radius},${clamped_radius} 0 0 ${sweep} ${coord_x + width_value},${y_arc}V${y_start}Z`
  }
  const x_start = flip ? coord_x + width_value : coord_x
  const x_arc = flip ? coord_x + clamped_radius : coord_x + width_value - clamped_radius
  const x_tip = flip ? coord_x : coord_x + width_value
  return `M${x_start},${coord_y}H${x_arc}A${clamped_radius},${clamped_radius} 0 0 ${sweep} ${x_tip},${coord_y + clamped_radius}V${
    coord_y + height_value - clamped_radius
  }A${clamped_radius},${clamped_radius} 0 0 ${sweep} ${x_arc},${coord_y + height_value}H${x_start}Z`
}

// === Line paths ===
// The text d3-shape's line() writes at its default 3-digit precision, byte for byte, built in a
// byte buffer. d3 formats each coordinate as a double (shortest round-trip digits) and appends
// it to a growing string, which was most of mounting many long lines (400 x 2000 points).
// Math.round(val * 1000) is an integer whose shortest decimal form, divided by 1000, is its own
// digits with a point three places in (trailing zeros dropped), so integer arithmetic writes
// the same characters; values past int32 (and NaN/Infinity) are formatted as d3 does.
const ASCII = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0))
// `.001` ... `.999` without trailing zeros, empty for a whole number
const FRACTION_BYTES = Array.from({ length: 1000 }, (_, frac) =>
  frac === 0 ? [] : ASCII(`.${String(frac).padStart(3, `0`).replace(/0+$/, ``)}`),
)
const path_decoder = new TextDecoder(`latin1`)
// One buffer shared by every call (tracing is synchronous), grown on demand
let path_bytes = new Uint8Array(1 << 14)
let path_len = 0
const digit_scratch = new Uint8Array(10)

// Room for one command: the letter, 6 int32 numbers of at most 12 bytes (sign, 7 digits and a
// 4-byte fraction) and 5 commas. A fallback text reserves its own length on top.
const COMMAND_BYTES = 1 + 6 * 12 + 5
const reserve = (n_bytes: number): void => {
  if (path_len + n_bytes <= path_bytes.length) return
  const grown = new Uint8Array(Math.max(path_bytes.length * 2, path_len + n_bytes))
  grown.set(path_bytes.subarray(0, path_len))
  path_bytes = grown
}

const write_number = (val: number): void => {
  const scaled = Math.round(val * 1000)
  if (!(scaled > -2_147_483_648 && scaled < 2_147_483_648)) {
    const codes = ASCII(`${scaled / 1000}`)
    reserve(codes.length + COMMAND_BYTES)
    for (const code of codes) path_bytes[path_len++] = code
    return
  }
  // -0 joins 0 here, as String(-0) is `0`
  let abs = Math.trunc(scaled)
  if (abs < 0) {
    path_bytes[path_len++] = 45 // -
    abs = -abs
  }
  let whole = Math.trunc(abs / 1000)
  const fraction = FRACTION_BYTES[abs - whole * 1000]
  let n_digits = 0
  do {
    const rest = Math.trunc(whole / 10)
    digit_scratch[n_digits++] = 48 + whole - rest * 10
    whole = rest
  } while (whole > 0)
  while (n_digits > 0) path_bytes[path_len++] = digit_scratch[--n_digits]
  for (const code of fraction) path_bytes[path_len++] = code
}
// A command letter, then its coordinates joined by commas
const write_letter = (letter: number): void => {
  reserve(COMMAND_BYTES)
  path_bytes[path_len++] = letter
}
const write_pair = (x: number, y: number): void => {
  write_number(x)
  path_bytes[path_len++] = 44 // ,
  write_number(y)
}

// The d3-path context a curve draws into. Line curves only close single-point subpaths, right
// after their moveTo, so unlike d3's Path no subpath start is tracked. They only draw lines and
// cubic curves, all interpolate_path reads.
const undrawn = (): never => {
  throw new Error(`line paths only draw lines and cubic curves`)
}
class PathWriter {
  moveTo(x: number, y: number): void {
    write_letter(77) // M
    write_pair(x, y)
  }
  lineTo(x: number, y: number): void {
    write_letter(76) // L
    write_pair(x, y)
  }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    write_letter(67) // C
    write_pair(x1, y1)
    path_bytes[path_len++] = 44
    write_pair(x2, y2)
    path_bytes[path_len++] = 44
    write_pair(x, y)
  }
  closePath(): void {
    write_letter(90) // Z
  }
  quadraticCurveTo = undrawn
  arcTo = undrawn
  arc = undrawn
  rect = undrawn
}

// d3.line().x(x_of).y(y_of).curve(curve).defined(defined)(points) ?? ``: a point failing
// `defined` lifts the pen, as in d3, whose segmentation loop this repeats
export function line_path<Point>(
  points: readonly Point[],
  curve: CurveFactory,
  x_of: (point: Point) => number,
  y_of: (point: Point) => number,
  defined?: (point: Point) => boolean,
): string {
  path_len = 0
  const output = curve(new PathWriter())
  let drawing = false
  for (let idx = 0; idx <= points.length; idx++) {
    const point = points[idx]
    if ((idx < points.length && (defined?.(point) ?? true)) !== drawing) {
      drawing = !drawing
      if (drawing) output.lineStart()
      else output.lineEnd()
    }
    if (drawing) output.point(x_of(point), y_of(point))
  }
  return path_decoder.decode(path_bytes.subarray(0, path_len))
}

// === Path morphing ===

// points: the end point of M and L, two controls and the end point of C, the start for Z
type PathCommand = { type: string; points: number[][] }

const lerp = (from: number[], to: number[], frac: number): number[] => [
  (1 - frac) * from[0] + frac * to[0],
  (1 - frac) * from[1] + frac * to[1],
]

// The M, L, C and Z commands line_path writes
const parse_path = (path: string): PathCommand[] => {
  let start: number[][] = []
  return (path.match(/[MLCZ][^MLCZ]*/g) ?? []).map((command) => {
    const type = command[0]
    if (type === `Z`) return { type, points: start }
    const coords = command.slice(1).split(`,`).map(Number)
    const points = []
    for (let idx = 0; idx < coords.length; idx += 2) points.push(coords.slice(idx, idx + 2))
    if (type === `M`) start = points
    return { type, points }
  })
}

// Cut the segment from `start` to a command into `n_parts` tracing the same shape (de
// Casteljau). Points added before a pen lift (M) wait where the line ends.
const split_segment = (start: number[], { type, points }: PathCommand, n_parts: number) => {
  const parts: PathCommand[] = []
  let rest = type === `M` ? [start, start] : [start, ...points]
  for (let n_left = n_parts; n_left > 1; n_left--) {
    const [left, right]: number[][][] = [[], []]
    for (let row = rest; row.length > 0;) {
      left.push(row[0])
      right.unshift(row[row.length - 1])
      row = row.slice(1).map((point, idx) => lerp(row[idx], point, 1 / n_left))
    }
    parts.push({ type: type === `C` ? type : `L`, points: left.slice(1) })
    rest = right
  }
  return [...parts, { type, points: type === `M` ? points : rest.slice(1) }]
}

// Points along a path from line_path, curves included, at most `step` px apart within `bounds`.
// Segments are halved until short, without the halves off the bounds: a zoomed-in line can reach
// millions of px past them.
export const path_points = (
  path: string,
  step: number,
  [x_min, x_max, y_min, y_max]: Vec4,
): number[][] => {
  const sample = (start: number[], command: PathCommand): number[][] => {
    const hull = [start, ...command.points]
    const off =
      hull.every(([x]) => x < x_min) ||
      hull.every(([x]) => x > x_max) ||
      hull.every(([, y]) => y < y_min) ||
      hull.every(([, y]) => y > y_max)
    if (off) return []
    const end = hull[hull.length - 1]
    // no longer than through its control points
    const length = pairs(hull).reduce(
      (sum, [[x_1, y_1], [x_2, y_2]]) => sum + Math.hypot(x_2 - x_1, y_2 - y_1),
      0,
    )
    if (length <= step) return [end]
    const [first, second] = split_segment(start, command, 2)
    return [...sample(start, first), ...sample(first.points[first.points.length - 1], second)]
  }
  return parse_path(path)
    .flatMap((command, idx, commands) => {
      const start = commands[idx - 1]?.points.at(-1)
      return start && command.type !== `M` ? sample(start, command) : command.points
    })
    .filter(([x, y]) => x >= x_min && x <= x_max && y >= y_min && y <= y_max)
}

// Spread extra points evenly over a path's segments until it has `n_commands`
const extend_path = (commands: PathCommand[], n_commands: number): PathCommand[] => {
  if (commands.length === n_commands) return commands
  const [first] = commands
  // grow out of a lone point
  const path: PathCommand[] =
    commands.length === 1 ? [first, { ...first, type: `L` }] : commands
  const first_part = (seg_idx: number) =>
    Math.ceil((seg_idx * (n_commands - 1)) / (path.length - 1))
  return path.flatMap((command, idx) => {
    if (idx === 0) return [command]
    const start = path[idx - 1].points.at(-1) ?? []
    return split_segment(start, command, first_part(idx) - first_part(idx - 1))
  })
}

// Tween interpolator between two paths from line_path or fill_paths. The one with fewer
// commands gains points along its segments, which keep their shape; an empty one is the other's
// first point. Commands are the target's, and progress 1 returns the target itself.
export const interpolate_path = (from: string, to: string): ((progress: number) => string) => {
  if (!from && !to) return () => to
  const [from_path, to_path] = [from || to, to || from].map((path) =>
    parse_path(path.replace(/Z$/, ``)),
  )
  if (!from) from_path.length = 1
  if (!to) to_path.length = 1
  const n_commands = Math.max(from_path.length, to_path.length)
  const targets = extend_path(to_path, n_commands)
  const sources = extend_path(from_path, n_commands).map(({ points }, idx) =>
    // where a line becomes a curve or back, its end point stands in for all of them
    targets[idx].points.map(
      (point, pt_idx, { length }) =>
        points.at(points.length === length ? pt_idx : -1) ?? point,
    ),
  )
  const end = [from || to, to || from].every((path) => path.endsWith(`Z`)) ? `Z` : ``
  return (progress) => {
    if (progress === 1) return to
    path_len = 0
    for (const [idx, { type, points }] of targets.entries()) {
      write_letter(type.charCodeAt(0))
      if (type === `Z`) continue
      for (const [pt_idx, point] of points.entries()) {
        if (pt_idx > 0) path_bytes[path_len++] = 44
        const [x, y] = lerp(sources[idx][pt_idx], point, progress)
        write_pair(x, y)
      }
    }
    return path_decoder.decode(path_bytes.subarray(0, path_len)) + end
  }
}
