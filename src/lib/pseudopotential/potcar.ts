// VASP pseudopotentials (POTCAR files, one dataset per element after another), converted from
// VASP's eV and Å to the Bohr and Rydberg of UPF files
import { BOHR_TO_ANGSTROM, HARTREE_TO_EV } from '#lib/constants.ts'
import { EV_PER_ENERGY_UNIT } from '#lib/spectral/frequency-units.ts'
import type { Pseudopotential, RadialChannel } from './parse.ts'
import { interpolate_radial } from './radial.ts'

const to_number = (token: string) => Number(token.replace(`D`, `E`)) // Fortran's 1.5D-002
const R_MAX = 10 // Bohr
const FUNCTIONALS: Record<string, string> = {
  CA: `LDA`,
  '91': `PW91`,
  PE: `PBE`,
  PS: `PBEsol`,
  RP: `RPBE`,
}

// Tables nothing here reads, a third of a file: a folder of all elements stays in memory
const UNUSED_TABLES =
  /^ *(?:m?kinetic energy.*|aepotential|core charge-density(?: \(pseudized\))?|pspotential valence only|local pseudopotential core|Reciprocal Space Part) *\n(?:[ \d.E+-]+\n)*/gim

// Datasets of a file, empty for other files like the PSCTR beside each POTCAR, a header only
export const split_potcar = (text: string): string[] =>
  text
    .split(`End of Dataset`)
    .flatMap((dataset) =>
      /^ *local part/m.test(dataset) ? [dataset.replaceAll(UNUSED_TABLES, ``)] : [],
    )

// What a file list needs of a dataset, without parsing its tables
export function potcar_header(dataset: string) {
  const tag = (name: string, value: string) =>
    new RegExp(`^\\s*${name}\\s*=\\s*(?<value>${value})`, `m`).exec(dataset)?.groups?.value
  const title = tag(`TITEL`, `.*\\S`)
  const element = tag(`VRHFIN`, `[A-Z][a-z]?`)
  const cutoff = Number(tag(`ENMAX`, `[\\d.]+`))
  if (!title || !element || !cutoff) throw new Error(`POTCAR lacks TITEL, VRHFIN or ENMAX`)
  return { label: title, element, wfc_cutoff: cutoff / EV_PER_ENERGY_UNIT.Ry }
}

export function parse_potcar(dataset: string): Pseudopotential {
  const { label: title, element, wfc_cutoff } = potcar_header(dataset)
  const fail = (what: string) => new Error(`POTCAR ${title}: ${what}`)
  const [header, tables = ``] = dataset.split(`END of PSCTR-controll parameters`)
  const tag = (name: string) =>
    new RegExp(`\\b${name}\\s*=\\s*(?<value>[^\\s;]+)`).exec(header)?.groups?.value ?? ``
  const z_valence = Number(tag(`ZVAL`) || NaN)
  if (Number.isNaN(z_valence)) throw fail(`no ZVAL`)

  // Every table is a line of words, then lines of numbers. A line that ends in a Fortran
  // logical, `24.7554 T` after the valence density, belongs to no table.
  const sections: { name: string; lines: string[] }[] = []
  for (const line of tables.split(`\n`)) {
    if (/^\s*[a-zA-Z]|[TF]\s*$/.test(line)) sections.push({ name: line.trim(), lines: [] })
    else sections.at(-1)?.lines.push(line)
  }
  const all = (name: string): Float64Array[] =>
    sections
      .filter((section) => section.name === name)
      .map(({ lines }) => {
        const values = Float64Array.from(lines.join(` `).trim().split(/\s+/), to_number)
        if (!values.every(Number.isFinite)) throw fail(`bad number in ${name}`)
        return values
      })

  // === Mesh ===
  // That of the partial waves, continued to R_MAX since it can end within 1 Å. Older ultrasoft and
  // norm-conserving files have neither.
  const grid = all(`grid`).at(0)
  const r_min = grid?.[0] ?? 1e-4
  const growth = grid ? Math.log(grid[grid.length - 1] / r_min) / (grid.length - 1) : 0.03
  const n_mesh = Math.max(
    grid?.length ?? 0,
    Math.ceil(Math.log((R_MAX * BOHR_TO_ANGSTROM) / r_min) / growth) + 1,
  )
  const mesh = Float64Array.from(
    { length: n_mesh },
    (_, idx) => r_min * Math.exp(growth * idx),
  )
  const radii = mesh.map((radius) => radius / BOHR_TO_ANGSTROM)

  // === Local potential and densities ===
  // Tabulated from q = 0 in steps of `dq` up to the number the local part starts with. Returns
  // the values f(r) = ∫ q² f(q) sin(qr)/(qr) dq / 2π² that belong to `scaled(q²f(q), q)`.
  const [local_part] = all(`local part`)
  if (!local_part) throw fail(`no local part`)
  const n_q = local_part.length - 1
  const dq = local_part[0] / n_q
  const from_q_space = (scaled: (q: number, idx: number) => number): Float64Array => {
    const integrand = Float64Array.from(
      { length: n_q },
      (_, idx) => (scaled(idx * dq, idx) * dq * (idx === 0 ? 0.5 : 1)) / (2 * Math.PI ** 2),
    )
    return mesh.map((radius) =>
      integrand.reduce((sum, value, idx) => {
        const phase = idx * dq * radius
        return sum + (phase === 0 ? value : (value * Math.sin(phase)) / phase)
      }, 0),
    )
  }
  const density_of = (name: string): Float64Array | undefined => {
    const [table] = all(name)
    return table && from_q_space((q, idx) => q * q * table[idx])
  }
  // the table leaves out the Coulomb potential of the ion, -4πZe²/q²
  const coulomb = 4 * Math.PI * z_valence * HARTREE_TO_EV * BOHR_TO_ANGSTROM
  const local = from_q_space((q, idx) => q * q * local_part[idx + 1] - coulomb)
  const valence = density_of(`atomic pseudo charge-density`)
  if (!valence) throw fail(`no valence density, it is a bare potential`)
  const core = density_of(`core charge-density (partial)`)

  // `STEP = 20.000 1.050`, then to the header's end errors in eV: at 20 eV and every 5% more
  const [first_cutoff, ratio, ...errors] =
    /STEP\s*=(?<numbers>[^=]*)$/
      .exec(header)
      ?.groups?.numbers.trim()
      .split(/\s+/)
      .map(Number) ?? []
  const cutoff_errors = errors.length > 0 && {
    cutoffs: errors.map((_, idx) => (first_cutoff * ratio ** idx) / EV_PER_ENERGY_UNIT.Ry),
    errors: errors.map((error) => error * 1000),
  }

  // === Projectors and partial waves ===
  const rows = (table: string | undefined): number[][] =>
    (table ?? ``)
      .split(`\n`)
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter((row) => row.length > 3 && row.every(Number.isFinite))
  const [, atom, description] = header.split(/Atomic configuration|Description/)
  const occupied = rows(atom).filter(([, , , , occupation]) => occupation > 0)
  // l, reference energy, then a type and cutoff radius (Bohr) once or twice. In the order of
  // the projectors, but for the one row of the channel the local potential replaces.
  const references = rows(description?.split(`Error from`)[0])
  const projector_tables = all(`Real Space Part`)
  const channels = all(`Non local Part`).flatMap(([l, count, extent]) =>
    Array.from({ length: count }, (_, idx) => {
      const [, energy, , first = 0, , second = 0] =
        references.filter(([row_l]) => row_l === l)[idx] ?? []
      return { l, extent, energy, cutoff_radius: Math.max(first, second) || undefined }
    }),
  )
  if (channels.length !== projector_tables.length) {
    throw fail(`expected ${channels.length} projectors, got ${projector_tables.length}`)
  }
  const to_bohr = Math.sqrt(BOHR_TO_ANGSTROM) // r·f(r) is in Å^-1/2
  const partial_waves = all(`pseudo wavefunction`)
  const all_electron_waves = all(`ae wavefunction`)
  return {
    element,
    type: grid ? `PAW` : tag(`LULTRA`).includes(`T`) ? `US` : `NC`,
    functional: FUNCTIONALS[tag(`LEXCH`)] ?? tag(`LEXCH`),
    z_valence,
    wfc_cutoff,
    radii,
    weights: radii.map((radius) => radius * growth),
    local: local.map((energy) => energy / EV_PER_ENERGY_UNIT.Ry),
    valence_density: valence.map(
      (density, idx) => 4 * Math.PI * mesh[idx] ** 2 * density * BOHR_TO_ANGSTROM,
    ),
    ...(cutoff_errors && { cutoff_errors }),
    ...(core && { core_density: core.map((density) => density * BOHR_TO_ANGSTROM ** 3) }),
    // Partial waves at the energy of an occupied shell are its orbital, the others are unbound
    // or a second one per shell
    orbitals: partial_waves.flatMap((values, idx) => {
      const { l, energy, cutoff_radius } = channels[idx]
      const shell = occupied.find((row) => row[1] === l && Math.abs(row[3] - energy) < 0.01)
      if (!shell) return []
      return {
        label: `${shell[0]}${`SPDF`[l]}`,
        l,
        cutoff_radius,
        occupation: shell[4],
        values: values.map((value) => value * to_bohr),
        all_electron: all_electron_waves[idx]?.map((value) => value * to_bohr),
      }
    }),
    projectors: channels.map(({ l, extent, cutoff_radius }, idx): RadialChannel => {
      const table = projector_tables[idx]
      const at = table.map((_, step) => (step * extent) / table.length)
      const values = interpolate_radial(
        at,
        table.map((value, step) => value * at[step] * to_bohr),
        mesh,
      )
      return { label: `l=${l}`, l, cutoff_radius, values }
    }),
  }
}
