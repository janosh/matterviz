import type { AnyStructure, Site } from '#lib/structure/index.ts'
import { make_site } from '#lib/structure/site.ts'
import { split_lines } from '#lib/trajectory/helpers.ts'
import {
  capitalize_symbol,
  mat3x3_from_rows,
  parse_element_symbol,
  parse_float_token,
  vec3_from_values,
} from './shared.ts'

// ORCA and OUTCAR both print Cartesian tensors as three rows, sometimes following a rule.
export function table_start(lines: string[], start: number): number {
  let idx = start
  while (idx < lines.length && /^-*$/.test(lines[idx].trim())) idx++
  return idx
}

export const read_cartesian_tensor = (lines: string[], start: number, context: string) =>
  mat3x3_from_rows(
    lines
      .slice(start, start + 3)
      .map((line) => line.trim().split(/\s+/).map(parse_float_token)),
    context,
  )

const ORCA_COORDINATES = /^[ \t]*CARTESIAN COORDINATES[ \t]*\(ANGSTROE?MS?\)[ \t]*$/im
const ORCA_TENSOR =
  /^[ \t]*(?:Total|Raw) (?<kind>shielding tensor|(?:EFG|HFC) matrix)[ \t]*\((?:all values in )?(?<units>[^)\r\n]+)\)[ \t]*:[ \t]*$/im
export const is_orca_output = (content: string): boolean =>
  /^[ \t]*\*[ \t]+O[ \t]+R[ \t]+C[ \t]+A[ \t]+\*/im.test(content.slice(0, 8192)) ||
  (ORCA_COORDINATES.test(content) && ORCA_TENSOR.test(content))

const ORCA_FIELDS = new Map([
  [`shielding tensor`, { key: `shielding`, unit: `ppm`, pattern: /^ppm$/i }],
  [
    `efg matrix`,
    { key: `electric_field_gradient`, unit: `au`, pattern: /^a\.?u\.?(?:\*\*-3)?$/i },
  ],
  [`hfc matrix`, { key: `hyperfine`, unit: `MHz`, pattern: /^MHz$/i }],
])

// Each optimization or compound job can print several geometries. Only interpret results
// following the last Angstrom block, using ORCA's zero-based nucleus numbers.
export function parse_orca(content: string): AnyStructure {
  const lines = split_lines(content)
  const header = lines.findLastIndex((line) => ORCA_COORDINATES.test(line))
  if (header === -1) throw new Error(`ORCA output has no Cartesian coordinates in Angstrom`)
  const sites: Site[] = []
  let idx = table_start(lines, header + 1)
  for (; idx < lines.length && lines[idx].trim(); idx++) {
    const [symbol, ...values] = lines[idx].trim().split(/\s+/)
    const context = `ORCA coordinate line ${idx + 1}`
    const element = parse_element_symbol(capitalize_symbol(symbol), context)
    const xyz = vec3_from_values(values.map(parse_float_token), context)
    sites.push(make_site(element, [0, 0, 0], xyz, `${sites.length}${element}`))
  }
  if (!sites.length) throw new Error(`ORCA coordinate table is empty`)
  const tensor_units: Record<string, string> = {}
  let nucleus: Site | undefined
  for (; idx < lines.length; idx++) {
    const line = lines[idx]
    if (/^\s*Nucleus\b/i.test(line)) {
      const address = /^\s*Nucleus(?:\s*:)?\s*(?<index>\d+)\s*(?<element>[a-z]{1,2})\b/i.exec(
        line,
      )?.groups
      nucleus = address && sites[Number(address.index)]
      if (address && nucleus?.species[0].element !== capitalize_symbol(address.element))
        throw new Error(`ORCA nucleus does not match the coordinate table on line ${idx + 1}`)
      continue
    }
    const tensor = ORCA_TENSOR.exec(line)?.groups
    if (!tensor) continue
    const field = ORCA_FIELDS.get(tensor.kind.toLowerCase())
    if (!field || !field.pattern.test(tensor.units))
      throw new Error(`Unexpected ORCA tensor units on line ${idx + 1}: ${line}`)
    const { key, unit } = field
    if (!nucleus) throw new Error(`Missing ORCA nucleus for ${key} on line ${idx + 1}`)
    if (Object.hasOwn(nucleus.properties, key))
      throw new Error(`Duplicate ORCA ${key} for nucleus ${nucleus.label}`)
    const start = table_start(lines, idx + 1)
    nucleus.properties[key] = read_cartesian_tensor(
      lines,
      start,
      `ORCA ${key} for ${nucleus.label}`,
    )
    tensor_units[key] = unit
    idx = start + 2
  }
  return Object.keys(tensor_units).length ? { sites, properties: { tensor_units } } : { sites }
}
