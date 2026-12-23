// Structures from a `matterviz-binary-v1` envelope (kind 'structures', wire format in
// extensions/anywidget/readme.md): thousands of small structures as one set of packed columns,
// about a tenth of their JSON size
import { element_from_atomic_number } from '#lib/element/helpers.ts'
import {
  checked_array,
  decode_binary_envelope,
  finite_values,
  matrix_at,
} from '#lib/io/binary-arrays.ts'
import type { BinaryArray } from '#lib/io/binary-arrays.ts'
import { display_idx } from '#lib/labels.ts'
import type { Vec3 } from '#lib/math.ts'
import { create_cart_to_frac } from '#lib/math.ts'
import type { AnyStructure, Site } from '#lib/structure/index.ts'
import { make_lattice } from '#lib/structure/parsers/shared.ts'
import { is_plain_object } from 'svelte-widgets/utils'

const FIXED_ARRAYS = new Set([`n_sites`, `numbers`, `positions`, `lattice`, `pbc`])
const SITE_PREFIX = `sites.`

// Reads a site's value of one property, undefined where the site lacks it
type SiteColumn = (site_idx: number) => unknown

function array_column(name: string, array: BinaryArray, n_total: number): SiteColumn {
  if (array.shape.length === 1) {
    const { values } = checked_array(array, name, [n_total])
    return (idx) => (Number.isFinite(values[idx]) ? values[idx] : undefined)
  }
  const { values } = checked_array(array, name, [n_total, 3], `float`)
  return (idx) =>
    Number.isFinite(values[3 * idx]) ? [...values.subarray(3 * idx, 3 * idx + 3)] : undefined
}

function list_column(key: string, values: unknown, n_total: number): SiteColumn {
  if (!Array.isArray(values) || values.length !== n_total)
    throw new TypeError(`Binary structures site property '${key}' must list ${n_total} values`)
  return (idx) => (values as unknown[])[idx] ?? undefined
}

export function structures_from_binary(payload: unknown): AnyStructure[] {
  const { arrays, fields } = decode_binary_envelope(payload, `structures`)
  const { structures, site_lists = {}, ...unknown_fields } = fields
  const unknown = [
    ...Object.keys(unknown_fields),
    ...Object.keys(arrays).filter(
      (name) => !FIXED_ARRAYS.has(name) && !name.startsWith(SITE_PREFIX),
    ),
  ]
  if (unknown.length)
    throw new TypeError(`Binary structures have unknown entries ${unknown.join(`, `)}`)
  if (!Array.isArray(structures) || !structures.every(is_plain_object))
    throw new TypeError(`Binary structures need a list of their JSON fields`)
  if (!is_plain_object(site_lists))
    throw new TypeError(`Binary structures site_lists must be an object`)

  const n_structures = structures.length
  const counts = checked_array(arrays.n_sites, `n_sites`, [n_structures], `integer`).values
  const n_total = Array.from(counts).reduce((total, count) => total + count, 0)
  const numbers = checked_array(arrays.numbers, `numbers`, [n_total], `integer`).values
  const positions = finite_values(
    checked_array(arrays.positions, `positions`, [n_total, 3], `float`),
    `positions`,
  )
  const cells = checked_array(arrays.lattice, `lattice`, [n_structures, 3, 3], `float`).values
  const pbc = checked_array(arrays.pbc, `pbc`, [n_structures, 3], `integer`).values
  const columns: [string, SiteColumn][] = Object.entries(site_lists).map(([key, values]) => [
    key,
    list_column(key, values, n_total),
  ])
  for (const [name, array] of Object.entries(arrays)) {
    if (!name.startsWith(SITE_PREFIX)) continue
    columns.push([name.slice(SITE_PREFIX.length), array_column(name, array, n_total)])
  }

  let offset = 0
  return structures.map((json_fields, structure_idx) => {
    const cell = matrix_at(cells, structure_idx * 9)
    const pbc_at = (axis: number): boolean => pbc[structure_idx * 3 + axis] !== 0
    // molecules have an all-NaN cell; make_lattice and to_frac reject a partly finite one
    const lattice = cell.flat().every(Number.isNaN)
      ? undefined
      : make_lattice(cell, [pbc_at(0), pbc_at(1), pbc_at(2)])
    const to_frac = lattice && create_cart_to_frac(lattice.matrix)
    const sites = Array.from({ length: counts[structure_idx] }, (_, idx): Site => {
      const site_idx = offset + idx
      const element = element_from_atomic_number(numbers[site_idx])
      if (!element)
        throw new RangeError(
          `Binary array 'numbers' has invalid atomic number ${numbers[site_idx]} at site ${display_idx(site_idx)}`,
        )
      const xyz = [...positions.subarray(3 * site_idx, 3 * site_idx + 3)] as Vec3
      const properties: Record<string, unknown> = {}
      for (const [key, value_at] of columns) {
        const value = value_at(site_idx)
        if (value !== undefined) properties[key] = value
      }
      return {
        species: [{ element, occu: 1 }],
        xyz,
        abc: to_frac ? to_frac(xyz) : [0, 0, 0],
        label: element,
        properties,
      }
    })
    offset += sites.length
    return { ...json_fields, sites, ...(lattice && { lattice }) }
  })
}
