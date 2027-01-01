// VASP vasprun.xml trajectory parsing: one frame per ionic step (a <calculation>, or the bare
// tags of a machine-learned force field step) with its final structure, forces, stress and
// energies.
// The file is scanned as text rather than parsed as XML: parsing runs in a worker without
// DOMParser, and a DOM of a multi-hundred-MB vasprun (projected DOS, eigenvalues per
// k-point) would dwarf the few tags a trajectory needs.
import { EV_PER_A3_TO_GPA } from '#lib/constants.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { parse_float_token } from '#lib/structure/parsers/shared.ts'
import type { TrajectoryFrame } from '#lib/trajectory/index.ts'
import {
  compute_force_stats,
  create_trajectory_frame,
  elem_symbol_from_token,
} from '#lib/trajectory/helpers.ts'
import type { ParsedTrajectory, WarnFn } from './shared.ts'
import { vasp_run, vasp_stress_metadata } from './shared.ts'

// Inner text of the first `<tag ... name="name">…</tag>` after `from`, or null when the tag
// is absent or unclosed. The close tag is looked up after the open tag, so a torn file never
// matches an earlier close tag by accident.
type TagBody = { body: string; end: number }
const tag_body = (text: string, tag: string, name = ``, from = 0): TagBody | null => {
  const attrs = name ? `[^>]*name="${name}"` : ``
  const open_pattern = new RegExp(`<${tag}${attrs}[^>]*>`, `g`)
  open_pattern.lastIndex = from
  const open = open_pattern.exec(text)
  if (!open) return null
  const close_tag = `</${tag}>`
  const body_start = open.index + open[0].length
  const close = text.indexOf(close_tag, body_start)
  if (close === -1) return null
  return { body: text.slice(body_start, close), end: close + close_tag.length }
}

// The last `<tag ...>…</tag>` in `text`, e.g. the final <structure> of an ionic step
const last_tag_body = (text: string, tag: string): TagBody | null => {
  const last_open = text.lastIndexOf(`<${tag}`)
  return last_open === -1 ? null : tag_body(text, tag, ``, last_open)
}

// Rows of a `<varray name="…">`: every `<v>` line as a number triple, NaNs for one holding what
// a diverged run writes: `NaN`, or asterisks for a value too wide for its field
const parse_varray = (text: string, name: string): Vec3[] | null => {
  const found = tag_body(text, `varray`, name)
  if (!found) return null
  const rows: Vec3[] = []
  for (const match of found.body.matchAll(/<v>(?<row>[^<]*)<\/v>/g)) {
    const raw = match.groups?.row ?? ``
    if (/\*|nan|inf/i.test(raw)) {
      rows.push([NaN, NaN, NaN])
      continue
    }
    const tokens = raw.trim().split(/\s+/)
    if (tokens.length !== 3) {
      throw new Error(`vasprun.xml <varray name="${name}"> row is not a triple: "${raw}"`)
    }
    const row = tokens.map(parse_float_token) as Vec3
    if (row.some((val) => !Number.isFinite(val))) {
      throw new Error(`vasprun.xml <varray name="${name}"> row is not numeric: "${raw}"`)
    }
    rows.push(row)
  }
  return rows
}

// `<i name="key">value</i>` anywhere in `text`, as a number or null
const scalar_of = (text: string, key: string): number | null => {
  const value = parse_float_token(tag_body(text, `i`, key)?.body)
  return Number.isFinite(value) ? value : null
}

// `<rc><c>a</c><c>b</c>…</rc>` rows of an <array>, as their cell strings
const array_rows = (text: string, name: string): string[][] | null => {
  const found = tag_body(text, `array`, name)
  if (!found) return null
  return [...found.body.matchAll(/<rc>(?<row>.*?)<\/rc>/gs)].map((row) =>
    [...(row.groups?.row ?? ``).matchAll(/<c>(?<cell>[^<]*)<\/c>/g)].map((cell) =>
      (cell.groups?.cell ?? ``).trim(),
    ),
  )
}

// Species per ion plus the mass of each ion's type, from <atominfo>
const parse_atominfo = (
  content: string,
): { elements: ElementSymbol[]; atom_masses: number[] | undefined } => {
  const atominfo = tag_body(content, `atominfo`)
  if (!atominfo) throw new Error(`vasprun.xml has no complete <atominfo> block`)
  const atoms = array_rows(atominfo.body, `atoms`)
  if (!atoms || atoms.length === 0) throw new Error(`vasprun.xml <atominfo> lists no atoms`)
  const elements = atoms.map(([symbol]) => {
    const element = elem_symbol_from_token(symbol)
    if (!element) {
      throw new Error(`Unknown element symbol in vasprun.xml <atominfo>: "${symbol}"`)
    }
    return element
  })
  // atomtypes rows: atomspertype, element, mass, valence, pseudopotential
  const masses_by_type = (array_rows(atominfo.body, `atomtypes`) ?? []).map((row) =>
    parse_float_token(row[2]),
  )
  const atom_masses = atoms.map(
    ([_symbol, type_idx]) => masses_by_type[parse_float_token(type_idx) - 1],
  )
  const masses_ok = atom_masses.every((mass) => Number.isFinite(mass) && mass > 0)
  return { elements, atom_masses: masses_ok ? atom_masses : undefined }
}

// Electronic energies of an ionic step in its last <scstep>, keyed by the metadata field they
// fill. VASP 5 mislabels the last two in the step's closing <energy> block.
const SCF_ENERGY_KEYS: [string, string][] = [
  [`e_fr_energy`, `energy`], // free energy TOTEN, VASP's headline energy
  [`e_wo_entrp`, `energy_wo_entropy`],
  [`e_0_energy`, `energy_sigma_0`],
]
// MD terms only the closing <energy> block carries
const MD_ENERGY_KEYS: [string, string][] = [
  [`kinetic`, `kinetic_energy`],
  [`total`, `total_energy`], // free energy plus kinetic and thermostat terms
]

export function parse_vasprun_xml(content: string, warn: WarnFn): ParsedTrajectory {
  if (!content.includes(`<modeling>`)) {
    throw new Error(`Not a vasprun.xml file: missing <modeling> root element`)
  }
  const { elements, atom_masses } = parse_atominfo(content)
  // The <parameters> echo carries every INCAR tag with its default, the <incar> echo only
  // what the user set, so the tags are read from the former and fall back to the whole file
  const parameters = tag_body(content, `parameters`)?.body ?? content
  const pstress_kbar = scalar_of(parameters, `PSTRESS`) ?? 0

  const frames: TrajectoryFrame[] = []
  const skipped: string[] = []
  // A machine-learned step writes <structure>, <varray>s and <energy> with no <calculation>
  // around them, or only its <energy>: then it makes no frame but still counts
  const step_pattern = /<(?<tag>calculation|structure|energy)>/g
  for (
    let step = 1, open = step_pattern.exec(content);
    open;
    step++, open = step_pattern.exec(content)
  ) {
    const close_tag = open.groups?.tag === `calculation` ? `</calculation>` : `</energy>`
    const close = content.indexOf(close_tag, open.index)
    if (close === -1) {
      // VASP appends the block as the ionic step runs, so a missing close tag is a run
      // still writing (or killed): drop the partial step rather than half-report it
      warn(`Dropping incomplete final vasprun.xml ${open[0]} block (ionic step ${step})`)
      break
    }
    step_pattern.lastIndex = close + close_tag.length
    if (open.groups?.tag === `energy`) continue
    const block = content.slice(open.index, step_pattern.lastIndex)

    // The last <structure> in the block is the geometry the forces and energies belong to
    const structure = last_tag_body(block, `structure`)
    if (!structure) {
      throw new Error(`vasprun.xml <calculation> block ${step} has no <structure>`)
    }
    const basis = parse_varray(structure.body, `basis`)
    const frac_positions = parse_varray(structure.body, `positions`)
    if (basis?.length !== 3) {
      throw new Error(`vasprun.xml ionic step ${step}: <varray name="basis"> is not 3 rows`)
    }
    if (!frac_positions || frac_positions.length !== elements.length) {
      throw new Error(
        `vasprun.xml ionic step ${step}: ${frac_positions?.length ?? 0} positions for ${elements.length} atoms`,
      )
    }
    // The SCF steps precede the structure; forces, stress and the step's closing <energy>
    // follow it, then in DFPT runs the linear-response <scstep>s, which are not its energies
    const scf_block = block.slice(0, structure.end)
    const after_structure = block.slice(structure.end)
    let forces = parse_varray(after_structure, `forces`)
    // steps of a blown-up run, skipped like other readers do
    if (![...basis, ...frac_positions, ...(forces ?? [])].every(math.is_finite_vec3_like)) {
      skipped.push(`Non-finite or overflowed vasprun.xml values in ionic step ${step}`)
      continue
    }
    const lattice_matrix = basis as Matrix3x3
    const frac_to_cart = math.create_frac_to_cart(lattice_matrix)
    const positions = frac_positions.map((frac) => frac_to_cart(frac))
    const metadata: Record<string, unknown> = {}
    if (forces && forces.length !== elements.length) {
      warn(
        `vasprun.xml ionic step ${step}: ${forces.length} force rows for ${elements.length} atoms, forces dropped`,
      )
      forces = null
    }
    // Per-atom forces go on the sites, only their statistics into the metadata (as every
    // other reader does: a metadata copy doubled them in memory and the data inspector)
    const site_properties = forces?.map((force) => ({ force }))
    if (forces) Object.assign(metadata, compute_force_stats(forces))
    const stress = parse_varray(after_structure, `stress`)
    if (stress?.length === 3 && stress.every(math.is_finite_vec3_like))
      Object.assign(metadata, vasp_stress_metadata(stress as Matrix3x3))
    const final_energies = tag_body(after_structure, `energy`)?.body ?? ``
    const last_scstep = last_tag_body(scf_block, `scstep`)?.body ?? ``
    const scf_energies = last_tag_body(last_scstep, `energy`)?.body ?? final_energies
    for (const [energy_block, keys] of [
      [scf_energies, SCF_ENERGY_KEYS],
      [final_energies, MD_ENERGY_KEYS],
    ] as const) {
      for (const [xml_key, key] of keys) {
        const value = scalar_of(energy_block, xml_key)
        if (value !== null) metadata[key] = value
      }
    }
    // The closing block's TOTEN adds terms VASP computes after the SCF loop (van der Waals
    // corrections), which belong to all three energies, and PV, which makes it the enthalpy
    const closing_toten = scalar_of(final_energies, `e_fr_energy`)
    if (closing_toten !== null && typeof metadata.energy === `number`) {
      const volume = Math.abs(math.det_3x3(lattice_matrix))
      const pv = ((pstress_kbar / 10) * volume) / EV_PER_A3_TO_GPA
      const post_scf = closing_toten - pv - metadata.energy
      // the PV part covers older VASP versions' slightly different eV
      if (Math.abs(post_scf) > 1e-6 * (1 + Math.abs(pv))) {
        for (const [, key] of SCF_ENERGY_KEYS) {
          if (typeof metadata[key] === `number`) metadata[key] += post_scf
        }
      }
      if (pv !== 0) metadata.enthalpy = closing_toten
    }
    const n_scf_steps = scf_block.split(`<scstep>`).length - 1
    if (n_scf_steps > 0) metadata.n_scf_steps = n_scf_steps

    frames.push(
      create_trajectory_frame(
        positions,
        elements,
        lattice_matrix,
        [true, true, true],
        step,
        metadata,
        site_properties,
        warn,
      ),
    )
  }
  if (frames.length === 0)
    throw new Error(skipped[0] ?? `vasprun.xml contains no complete <calculation>`)
  if (skipped.length > 0)
    warn(`Skipping ${skipped.length} vasprun.xml frame(s): ${skipped[0]}`)

  const version = tag_body(content, `i`, `version`)?.body.trim()
  return vasp_run(`vasprun`, frames, atom_masses, {
    ibrion: scalar_of(parameters, `IBRION`),
    potim: scalar_of(parameters, `POTIM`),
    version,
  })
}
