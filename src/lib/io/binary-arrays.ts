// Decoding of the `matterviz-binary-v1` wire format (extensions/anywidget/readme.md): a JSON
// envelope whose `arrays` entries carry { dtype, shape, data } with `data` a raw little-endian
// buffer (anywidget hands over a DataView). Every mismatch throws: no JSON fallback.

import type { Matrix3x3 } from '#lib/math.ts'
import { is_plain_object } from 'svelte-widgets/utils'

export const BINARY_FORMAT = `matterviz-binary-v1`

const DTYPES = {
  float32: Float32Array,
  float64: Float64Array,
  int8: Int8Array,
  int16: Int16Array,
  int32: Int32Array,
  uint8: Uint8Array,
  uint16: Uint16Array,
  uint32: Uint32Array,
} as const
export type BinaryDtype = keyof typeof DTYPES

export interface BinaryArray {
  values: InstanceType<(typeof DTYPES)[BinaryDtype]>
  dtype: BinaryDtype
  shape: number[]
}

// Envelopes are recognised by their format tag alone, so a JSON payload never reaches the
// binary decoder and a broken binary one never falls through to the JSON parser
export const is_binary_envelope = (value: unknown): boolean =>
  is_plain_object(value) && value.format === BINARY_FORMAT

export function decode_binary_array(spec: unknown, name: string): BinaryArray {
  if (!is_plain_object(spec)) throw new TypeError(`Binary array '${name}' must be an object`)
  const { dtype, data } = spec
  if (typeof dtype !== `string` || !Object.hasOwn(DTYPES, dtype)) {
    throw new TypeError(
      `Binary array '${name}' has unknown dtype ${JSON.stringify(dtype)}, expected one of ${Object.keys(DTYPES).join(`, `)}`,
    )
  }
  // Copy before validation so holes can't slip past both every() and reduce().
  const shape = Array.isArray(spec.shape) ? [...spec.shape] : null
  if (!shape?.every((size): size is number => Number.isSafeInteger(size) && size >= 0)) {
    throw new TypeError(
      `Binary array '${name}' shape must be a list of non-negative integers, got ${JSON.stringify(spec.shape)}`,
    )
  }
  let bytes: Uint8Array
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data)
  else if (ArrayBuffer.isView(data))
    bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  else
    throw new TypeError(
      `Binary array '${name}' data must be an ArrayBuffer, DataView or typed array, got ${typeof data}`,
    )
  const Type = DTYPES[dtype as BinaryDtype]
  const length = shape.reduce((product, size) => product * size, 1)
  const expected_bytes = length * Type.BYTES_PER_ELEMENT
  if (bytes.byteLength !== expected_bytes) {
    throw new RangeError(
      `Binary array '${name}' has ${bytes.byteLength} bytes but ${dtype} shape [${shape.join(`, `)}] needs ${expected_bytes}`,
    )
  }
  // Zero-copy view when aligned, else one copy into a fresh (aligned) buffer. Typed arrays read
  // native byte order, which is little-endian on every platform browsers ship for
  const source = bytes.byteOffset % Type.BYTES_PER_ELEMENT === 0 ? bytes : bytes.slice()
  // SharedArrayBuffer-backed views work the same; the constructors' types only name ArrayBuffer
  const values = new Type(source.buffer as ArrayBuffer, source.byteOffset, length)
  return { values, dtype: dtype as BinaryDtype, shape }
}

// Validate the envelope and decode every array of it. `fields` are the remaining JSON fields
// (pbc, metadata, lattice, ...)
export function decode_binary_envelope(
  value: unknown,
  kind: string,
): { arrays: Record<string, BinaryArray>; fields: Record<string, unknown> } {
  if (!is_plain_object(value)) throw new TypeError(`Binary ${kind} payload must be an object`)
  if (value.format !== BINARY_FORMAT) {
    throw new TypeError(
      `Binary ${kind} payload format must be '${BINARY_FORMAT}', got ${JSON.stringify(value.format)}`,
    )
  }
  if (value.kind !== kind) {
    throw new TypeError(
      `Binary payload kind must be '${kind}', got ${JSON.stringify(value.kind)}`,
    )
  }
  if (!is_plain_object(value.arrays))
    throw new TypeError(`Binary ${kind} payload needs an arrays map`)
  const { format: _format, kind: _kind, arrays, ...fields } = value
  const decoded = Object.entries(arrays).map(([name, spec]) => [
    name,
    decode_binary_array(spec, name),
  ])
  return { arrays: Object.fromEntries(decoded), fields }
}

// The array, after checking it exists, its shape equals `shape` (null entries match any size)
// and its dtype is of the `dtype` class when given
export function checked_array(
  array: BinaryArray | undefined,
  name: string,
  shape: readonly (number | null)[],
  dtype?: `float` | `integer`,
): BinaryArray {
  if (!array) throw new TypeError(`Binary payload needs a '${name}' array`)
  const shape_ok =
    array.shape.length === shape.length &&
    shape.every((size, idx) => size === null || size === array.shape[idx])
  if (!shape_ok) {
    const want = shape.map((size) => size ?? `*`).join(`, `)
    throw new RangeError(
      `Binary array '${name}' must have shape [${want}], got [${array.shape.join(`, `)}]`,
    )
  }
  if (dtype && array.dtype.startsWith(`float`) !== (dtype === `float`)) {
    throw new TypeError(`Binary array '${name}' dtype must be ${dtype}, got ${array.dtype}`)
  }
  return array
}

// Values of an array that must hold only finite numbers (indexed loop: millions of values)
export function finite_values({ values }: BinaryArray, name: string): BinaryArray[`values`] {
  const { length } = values
  for (let idx = 0; idx < length; idx++) {
    if (!Number.isFinite(values[idx]))
      throw new RangeError(`Binary array '${name}' has non-finite value at flat index ${idx}`)
  }
  return values
}

// The row-major 3x3 matrix starting at `offset`
export const matrix_at = (values: ArrayLike<number>, offset: number): Matrix3x3 => [
  [values[offset], values[offset + 1], values[offset + 2]],
  [values[offset + 3], values[offset + 4], values[offset + 5]],
  [values[offset + 6], values[offset + 7], values[offset + 8]],
]

// A plot series whose numeric columns (x, y, color_values, size_values, ...) travel as binary
// arrays: envelope kind `plot-series`, every array 1D and of one length, the remaining JSON
// fields (label, markers, styles, ..., `series_kind` as the `kind` of a box or violin) spread
// back onto the series. Arrays named
// `metadata.<key>` become per-point `metadata` objects, non-finite values as null (as JSON
// metadata would carry them), so large curves keep their hover data without per-point JSON
export function series_from_binary(value: unknown): Record<string, unknown> {
  const { arrays, fields: sent } = decode_binary_envelope(value, `plot-series`)
  const { series_kind, ...rest } = sent
  const fields = series_kind === undefined ? rest : { ...rest, kind: series_kind }
  const columns = Object.entries(arrays).map(([name, { values, shape }]) => {
    if (shape.length !== 1) {
      throw new TypeError(
        `Binary plot-series array '${name}' must be 1D, got shape [${shape.join(`, `)}]`,
      )
    }
    return [name, values] as const
  })
  const meta_prefix = `metadata.`
  const data_cols = columns.filter(([name]) => !name.startsWith(meta_prefix))
  const meta_cols = columns
    .filter(([name]) => name.startsWith(meta_prefix))
    .map(([name, values]) => [name.slice(meta_prefix.length), values] as const)
  const field_names = [
    ...data_cols.map(([name]) => name),
    ...(meta_cols.length ? [`metadata`] : []),
  ]
  const shadowed = field_names.filter((name) => Object.hasOwn(fields, name))
  if (shadowed.length) {
    throw new TypeError(
      `Binary plot-series fields ${shadowed.join(`, `)} are sent both as arrays and as JSON`,
    )
  }
  const lengths = new Set(columns.map(([, values]) => values.length))
  if (lengths.size > 1) {
    const sizes = columns.map(([name, values]) => `${name}=${values.length}`).join(`, `)
    throw new RangeError(`Binary plot-series arrays must share one length, got ${sizes}`)
  }
  const series: Record<string, unknown> = { ...fields, ...Object.fromEntries(data_cols) }
  if (meta_cols.length) {
    // indexed column loops: ~1.5x faster than Array.from + for-of over columns at 1e6
    // points (per-point objects stay eager, as ScatterPlot materializes every point anyway)
    const keys = meta_cols.map(([key]) => key)
    const columns_by_key = meta_cols.map(([, vals]) => vals)
    const metadata: Record<string, number | null>[] = []
    for (let point_idx = 0; point_idx < columns_by_key[0].length; point_idx++) {
      const meta: Record<string, number | null> = {}
      for (let col = 0; col < keys.length; col++) {
        const num = columns_by_key[col][point_idx]
        meta[keys[col]] = Number.isFinite(num) ? num : null
      }
      metadata.push(meta)
    }
    series.metadata = metadata
  }
  return series
}
