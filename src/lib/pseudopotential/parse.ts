// Quantum ESPRESSO pseudopotentials (UPF versions 1 and 2). Units stay the format's own:
// Bohr and Rydberg.

import { coerce_elem_symbol } from '#lib/element/helpers.ts'

// A radial function times r, on the pseudopotential's mesh
export interface RadialChannel {
  label: string // e.g. `3P`, or `3P j=3/2` with spin-orbit coupling
  l: number
  // Bohr: outside, the pseudo-orbital matches the all-electron one. An ultrasoft orbital only
  // does so from its larger ultrasoft radius on.
  cutoff_radius?: number
  values: Float64Array // r·f(r), shorter than the mesh where the file's table ends early
}

// In the Bohr and Rydberg of UPF files, whatever the source
export interface Pseudopotential {
  element: string
  type: `NC` | `US` | `PAW` // norm-conserving, ultrasoft, projector augmented wave
  functional: string
  z_valence: number
  // Suggested plane-wave cutoffs in Ry, unset when the file gives none
  wfc_cutoff?: number
  rho_cutoff?: number
  radii: Float64Array // Bohr
  weights: Float64Array // dr per mesh index, for integrals over the mesh
  local: Float64Array // local potential in Ry
  valence_density: Float64Array // 4πr²ρ(r) in electrons per Bohr
  core_density?: Float64Array // ρ(r) of the nonlinear core correction in electrons per Bohr³
  // The all-electron orbital r·φ(r) that a pseudo-orbital replaces, where the file has it
  orbitals: (RadialChannel & { occupation: number; all_electron?: Float64Array })[]
  projectors: RadialChannel[]
  // The kinetic energy (meV) all electrons of the atom together miss at each cutoff (Ry), where
  // the file tabulates it
  cutoff_errors?: { cutoffs: number[]; errors: number[] }
}

type Section = { attrs: Record<string, string>; body: string }

const ATTRS = String.raw`(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*`

// All sections of a tag, in file order. Not an XML parser: version 1 is not XML, and neither
// are version 2 files with a bare < or & in their free-text PP_INFO.
const sections = (text: string, tag: string): Section[] => {
  const opening = new RegExp(
    `<${tag.replaceAll(`.`, `\\.`)}(?<attrs>${ATTRS})\\s*(?<end>/?)>`,
    `g`,
  )
  return Array.from(text.matchAll(opening), ({ 0: match, index, groups }) => {
    const start = index + match.length
    const close = groups?.end ? start : text.indexOf(`</${tag}>`, start)
    if (close === -1) throw new Error(`UPF section ${tag} is not closed`)
    const attrs = Array.from(
      (groups?.attrs ?? ``).matchAll(
        /(?<key>[\w:.-]+)\s*=\s*(?:"(?<dbl>[^"]*)"|'(?<sgl>[^']*)')/g,
      ),
      ({ groups: attr }) => [attr?.key, (attr?.dbl ?? attr?.sgl ?? ``).trim()],
    )
    return { attrs: Object.fromEntries(attrs), body: text.slice(start, close) }
  })
}

const section = (text: string, tag: string): Section => {
  const [found] = sections(text, tag)
  if (!found) throw new Error(`UPF file has no ${tag} section`)
  return found
}

// Fortran writes 1.5D-3, and drops the letter for three-digit exponents (1.5-103)
const to_number = (token: string | undefined, what: string): number => {
  const number = token
    ?.replace(/[dD]/, `E`)
    .replace(/(?<digit>[\d.])(?<sign>[+-])/, `$<digit>E$<sign>`)
  const value = number === `` ? NaN : Number(number)
  if (!Number.isFinite(value))
    throw new TypeError(`UPF ${what}: expected a number, got ${token}`)
  return value
}

// The first `count` numbers of a section, padded with the zeros a shorter projector leaves out
const read_numbers = (body: string, count: number, what: string, stored = count) => {
  const tokens = body.trim().split(/\s+/)
  if (tokens.length < stored || stored > count) {
    throw new Error(`UPF ${what}: expected ${stored} of ${count} values, got ${tokens.length}`)
  }
  const values = new Float64Array(count)
  for (let idx = 0; idx < stored; idx++) values[idx] = to_number(tokens[idx], what)
  return values
}

const pseudo_type = (name: string): Pseudopotential[`type`] => {
  if (name === `NC` || name === `PAW`) return name
  if (name === `US` || name === `USPP`) return `US`
  throw new Error(`Unsupported UPF pseudopotential type ${name}`)
}

const positive = (value: number): number | undefined => (value > 0 ? value : undefined)
// Some files name all orbitals `NL`, or none, instead of by their shell
const channel_label = (name: string | undefined, l: number, total_j?: number) => {
  const label = /^\d[spdf]/i.test(name ?? ``) ? name?.toUpperCase() : `l=${l}`
  return total_j === undefined ? `${label}` : `${label} j=${total_j * 2}/2`
}
// ONCVPSP writes one radius for all projectors, and the real one of each l in its input: a
// table of `l, rc, ep, ...`
const oncvpsp_radii = (text: string) => {
  const rows =
    /<PP_INPUTFILE>[^<]*?\n#\s*l,\s*rc,.*\n(?<rows>(?:\s*\d.*\n)+)/.exec(text)?.groups?.rows ??
    ``
  return new Map(
    Array.from(rows.matchAll(/^\s*(?<l>\d+)\s+(?<radius>\S+)/gm), ({ groups }) => [
      Number(groups?.l),
      to_number(groups?.radius, `PP_INPUTFILE rc`),
    ]),
  )
}

// What a file list needs, without parsing the tables. Version 1 headers are positional: one
// value (or a few) per line, then a description.
export function upf_header(text: string) {
  if (/<(?:qe_pp:)?pseudo\b/.test(text)) {
    throw new Error(`Schema-based UPF (qe_pp:pseudo) is not supported, only versions 1 and 2`)
  }
  const { attrs, body } = section(text, `PP_HEADER`)
  const lines = body.trim().split(`\n`)
  const [name = ``, cutoff] =
    `z_valence` in attrs
      ? [attrs.element, attrs.wfc_cutoff]
      : [lines[1], lines[7]].map((line) => line?.trim().split(/\s+/)[0])
  const element = coerce_elem_symbol(
    name.slice(0, 1).toUpperCase() + name.slice(1).toLowerCase(),
  )
  if (!element) throw new Error(`UPF header names no element, got "${name}"`)
  // many files say 0 for unknown
  return { element, wfc_cutoff: cutoff ? positive(to_number(cutoff, `cutoff`)) : undefined }
}

export function parse_upf(text: string): Pseudopotential {
  const { element, wfc_cutoff } = upf_header(text)
  const header = section(text, `PP_HEADER`)
  const shared = (n_mesh: number, has_core: boolean) => {
    if (n_mesh < 4) throw new Error(`UPF mesh needs 4 points, got ${n_mesh}`)
    const read = (tag: string) => read_numbers(section(text, tag).body, n_mesh, tag)
    return {
      radii: read(`PP_R`),
      weights: read(`PP_RAB`),
      local: read(`PP_LOCAL`),
      valence_density: read(`PP_RHOATOM`),
      ...(has_core && { core_density: read(`PP_NLCC`) }),
    }
  }
  const { rho_cutoff = 0, ...data } =
    `z_valence` in header.attrs
      ? parse_v2(text, header.attrs, shared)
      : parse_v1(text, header.body, shared)
  // ONCVPSP writes the radius of its mesh in place of a density cutoff
  const has_rho_cutoff = wfc_cutoff && rho_cutoff >= wfc_cutoff
  // The overall sign of an orbital means nothing. A positive outermost lobe, as in all POTCARs,
  // makes those of different files comparable.
  const orbitals = data.orbitals.map(({ values, ...orbital }) => {
    const peak = values.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
    const outer = values.findLast((value) => Math.abs(value) > 0.1 * peak) ?? 0
    return { ...orbital, values: outer < 0 ? values.map((value) => -value) : values }
  })
  return { ...data, orbitals, element, wfc_cutoff, ...(has_rho_cutoff && { rho_cutoff }) }
}

type VersionData = Omit<Pseudopotential, `element` | `wfc_cutoff`>
type SharedReader = (
  n_mesh: number,
  has_core: boolean,
) => Pick<Pseudopotential, `radii` | `weights` | `local` | `valence_density` | `core_density`>

function parse_v2(
  text: string,
  header: Record<string, string>,
  shared: SharedReader,
): VersionData {
  const number = (attrs: Record<string, string>, key: string) => to_number(attrs[key], key)
  const optional = (value: string | undefined, key: string) =>
    value ? to_number(value, key) : 0
  const flag = (key: string) => /^\.?t/i.test(header[key] ?? ``)
  // not the header's mesh_size, which ATOMPAW writes smaller than its arrays
  const n_mesh = section(text, `PP_R`).body.trim().split(/\s+/).length
  // j of each orbital or projector, in its own section
  const total_j = (tag: string, key: string, idx: number) =>
    flag(`has_so`) ? number(section(text, `${tag}.${idx}`).attrs, key) : undefined
  const oncvpsp = oncvpsp_radii(text)
  type Attrs = Section[`attrs`]
  const channel = (tag: string, l_key: string, j_value?: number): [RadialChannel, Attrs] => {
    const { attrs, body } = section(text, tag)
    const l = number(attrs, l_key)
    const cutoff_radii = [
      `cutoff_radius`,
      `ultrasoft_cutoff_radius`,
      `norm_conserving_radius`,
    ].map((key) => optional(attrs[key], key))
    const label = channel_label(attrs.label, l, j_value)
    const cutoff_radius = oncvpsp.get(l) ?? positive(Math.max(...cutoff_radii))
    const n_stored = Math.min(optional(attrs.size, `size`) || n_mesh, n_mesh)
    const values = read_numbers(body, n_mesh, tag, n_stored)
    return [{ label, l, cutoff_radius, values }, attrs]
  }
  const indices = (key: string) =>
    Array.from({ length: number(header, key) }, (_, idx) => idx + 1)
  const projectors = indices(`number_of_proj`).map(
    (idx) =>
      channel(`PP_BETA.${idx}`, `angular_momentum`, total_j(`PP_RELBETA`, `jjj`, idx))[0],
  )
  return {
    type: pseudo_type(header.pseudo_type),
    functional: (header.functional ?? `functional not named`).replaceAll(/\s+/g, ` `),
    z_valence: number(header, `z_valence`),
    rho_cutoff: optional(header.rho_cutoff, `rho_cutoff`),
    ...shared(n_mesh, flag(`core_correction`)),
    orbitals: indices(`number_of_wfc`).flatMap((idx) => {
      const [orbital, attrs] = channel(`PP_CHI.${idx}`, `l`, total_j(`PP_RELWFC`, `jchi`, idx))
      const occupation = number(attrs, `occupation`)
      // ATOMPAW, which labels no orbital, also lists its unbound partial waves
      if (!attrs.label && occupation === 0) return []
      // ATOMPAW gives radii only for the projectors
      const radii = projectors.flatMap(({ l, cutoff_radius }) =>
        l === orbital.l ? [cutoff_radius ?? 0] : [],
      )
      return {
        ...orbital,
        cutoff_radius: orbital.cutoff_radius ?? positive(Math.max(...radii)),
        occupation,
      }
    }),
    projectors,
  }
}

function parse_v1(text: string, header: string, shared: SharedReader): VersionData {
  const lines = header.trim().split(`\n`)
  const fields = lines.map((line) => line.trim().split(/\s+/))
  const field = (row: number, what: string, col = 0) => to_number(fields[row]?.[col], what)
  const n_mesh = field(9, `mesh size`)
  // `2s  0  2.00          Wavefunction`, then its values
  const waves = section(text, `PP_PSWFC`)
    .body.split(/^(?=.*Wavefunction)/m)
    .slice(1)
  if (waves.length !== field(10, `number of wavefunctions`)) {
    throw new Error(
      `UPF PP_PSWFC: expected ${fields[10][0]} wavefunctions, got ${waves.length}`,
    )
  }
  // drops the first line of a block, returning its fields
  const split_line = (body: string): [string[], string] => {
    const end = body.indexOf(`\n`)
    return [body.slice(0, end).trim().split(/\s+/), body.slice(end + 1)]
  }
  return {
    type: pseudo_type(fields[2][0]),
    functional: lines[4]
      .replace(/Exchange-Corr.*/, ``)
      .trim()
      .replaceAll(/\s+/g, ` `),
    z_valence: field(5, `valence charge`),
    rho_cutoff: field(7, `density cutoff`, 1),
    ...shared(n_mesh, /^\.?t/i.test(fields[3][0])),
    orbitals: waves.map((block) => {
      const [[name, l_text, occupation], body] = split_line(block)
      const l = to_number(l_text, `PP_PSWFC l`)
      return {
        label: channel_label(name, l),
        l,
        occupation: to_number(occupation, `PP_PSWFC occupation`),
        values: read_numbers(body, n_mesh, `PP_PSWFC`),
      }
    }),
    // `1  0  Beta  L`, the number of values, the values (then sometimes cutoff radii)
    projectors: sections(text, `PP_BETA`).map(({ body }) => {
      const [[, l_text], rest] = split_line(body.trimStart())
      const [[stored], values] = split_line(rest)
      const l = to_number(l_text, `PP_BETA l`)
      const n_stored = to_number(stored, `PP_BETA size`)
      return { label: `l=${l}`, l, values: read_numbers(values, n_mesh, `PP_BETA`, n_stored) }
    }),
  }
}
