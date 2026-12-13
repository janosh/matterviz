import { partition_point, type Point2D, type Vec2 } from '#lib/math.ts'

// Markers can share x coordinates. Cropping a spline needs a strictly ordered path.
export function column_direction(values: ArrayLike<number>, strict: boolean): -1 | 0 | 1 {
  if (!values.length || (strict && values.length === 1)) return 0
  let previous = values[0]
  const last = values[values.length - 1]
  if (!Number.isFinite(previous) || !Number.isFinite(last)) return 0
  const direction = last >= previous ? 1 : -1
  for (let idx = 1; idx < values.length; idx++) {
    const value = values[idx]
    if (!Number.isFinite(value)) return 0
    const step = (value - previous) * direction
    if (strict ? step <= 0 : step < 0) return 0
    previous = value
  }
  return direction
}

const read_x = (value: number | Point2D) => (typeof value === `number` ? value : value.x)

// Half-open index window for an inclusive x range, on raw columns or materialized points.
export const x_window = (
  values: ArrayLike<number | Point2D>,
  min: number,
  max: number,
  order: -1 | 0 | 1,
): Vec2 =>
  order === 0 || Number.isNaN(min) || Number.isNaN(max)
    ? [0, values.length]
    : [
        partition_point(values, (value) =>
          order > 0 ? read_x(value) < min : read_x(value) > max,
        ),
        partition_point(values, (value) =>
          order > 0 ? read_x(value) <= max : read_x(value) >= min,
        ),
      ]
